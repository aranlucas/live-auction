import { DurableObject } from "cloudflare:workers";
import { activeSessions } from "./auth";
import { z } from "zod";
import {
  actorSchema,
  auctionIdSchema,
  realtimeEventMessageSchema,
  realtimeQuerySchema,
  type RealtimeEventMessage,
} from "./model";
import { AUCTION_SUBPROTOCOL, HEARTBEAT_PING, HEARTBEAT_PONG } from "./realtime-protocol";

const MAX_CONNECTIONS_PER_SHARD = 2_000;

const RETAINED_EVENTS = 500;

const RESERVED_CLOSE_CODES = new Set([1004, 1005, 1006, 1015]);

export const attachmentSchema = z.strictObject({
  actor: actorSchema,
  auctionId: auctionIdSchema,
  ready: z.boolean(),
  cursor: z.int().nonnegative(),
});

const storedMessageRowSchema = z.strictObject({
  sequence: z.int().positive(),
  message_json: z.string(),
});

export class AuctionFanout extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS messages (
          sequence INTEGER PRIMARY KEY,
          message_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
    `);
  }

  async publish(value: RealtimeEventMessage): Promise<void> {
    const message = realtimeEventMessageSchema.parse(value);
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO messages (sequence, message_json, created_at) VALUES (?, ?, ?)",
      message.event.sequence,
      JSON.stringify(message),
      Date.now(),
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM messages WHERE sequence <= ?",
      message.event.sequence - RETAINED_EVENTS,
    );

    await this.checkSockets(message.event.sequence);
  }

  async alarm(): Promise<void> {
    await this.checkSockets(0);
    await this.scheduleCheck();
  }

  private async scheduleCheck(): Promise<void> {
    let next = Infinity;

    for (const socket of this.ctx.getWebSockets()) {
      const parsed = attachmentSchema.safeParse(socket.deserializeAttachment());

      if (parsed.success && socket.readyState === WebSocket.OPEN) {
        next = Math.min(next, parsed.data.actor.expiresAt, Date.now() + 15000);
      }
    }

    if (Number.isFinite(next) && next < ((await this.ctx.storage.getAlarm()) ?? Infinity)) {
      await this.ctx.storage.setAlarm(next);
    }
  }

  private async checkSockets(through: number, only?: WebSocket): Promise<void> {
    const sockets = only ? [only] : this.ctx.getWebSockets();

    const entries = sockets.flatMap((socket) => {
      const parsed = attachmentSchema.safeParse(socket.deserializeAttachment());

      if (!parsed.success) {
        socket.close(1008, "Sign in again");

        return [];
      }

      return [{ socket, actor: parsed.data.actor }];
    });

    const sessions = await activeSessions(
      entries.map((entry) => entry.actor),
      this.env,
    ).catch(() => new Set<string>());

    const replay = new Map<number, RealtimeEventMessage[]>();

    for (const { socket, actor } of entries) {
      if (socket.readyState !== WebSocket.OPEN) {
        continue;
      }

      const attachment = attachmentSchema.parse(socket.deserializeAttachment());

      const authorized = actor.sid
        ? sessions.has(actor.sid)
        : this.env.DEMO_MODE === "enabled" && actor.auctionId === attachment.auctionId;

      if (!authorized || actor.expiresAt <= Date.now()) {
        socket.close(1008, "Access expired or revoked");
        continue;
      }

      if (through <= attachment.cursor || !attachment.ready) {
        continue;
      }

      try {
        const messages = replay.get(attachment.cursor) ?? this.readMessagesAfter(attachment.cursor);

        replay.set(attachment.cursor, messages);

        for (const message of messages) {
          if (message.event.sequence > through) {
            break;
          }

          socket.send(JSON.stringify(message));
          attachment.cursor = message.event.sequence;
        }

        socket.serializeAttachment(attachment);
      } catch {
        socket.close(1011, "Realtime delivery failed");
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (this.ctx.getWebSockets().length >= MAX_CONNECTIONS_PER_SHARD) {
      return Response.json(
        {
          ok: false,
          error: {
            status: 503,
            code: "REALTIME_SHARD_FULL",
            message: "This realtime shard is full; reconnect to be assigned again",
          },
        },
        { status: 503 },
      );
    }

    const auctionId = auctionIdSchema.parse(request.headers.get("X-Auction-Id"));

    const { afterSequence } = realtimeQuerySchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );

    const actor = actorSchema.parse(
      JSON.parse(decodeURIComponent(request.headers.get("X-Auction-Actor") ?? "")),
    );

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ actor, auctionId, ready: false, cursor: afterSequence ?? 0 });

    const bootstrap =
      await this.ctx.exports.Auction.getByName(auctionId).getRealtimeBootstrap(afterSequence);

    if (!bootstrap.ok) {
      server.close(1008, bootstrap.error.code);

      return Response.json(bootstrap, { status: bootstrap.error.status });
    }

    await this.checkSockets(0, server);

    if (server.readyState !== WebSocket.OPEN) {
      return new Response("Access expired", { status: 401 });
    }

    server.send(JSON.stringify(bootstrap.message));
    let cursor = bootstrap.message.cursor;

    for (const message of this.readMessagesAfter(cursor)) {
      server.send(JSON.stringify(message));
      cursor = message.event.sequence;
    }

    server.serializeAttachment({ actor, auctionId, ready: true, cursor });
    await this.scheduleCheck();

    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": AUCTION_SUBPROTOCOL },
    });
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.checkSockets(0, socket);

    if (socket.readyState === WebSocket.OPEN && message === HEARTBEAT_PING) {
      socket.send(HEARTBEAT_PONG);
    }
  }

  webSocketClose(socket: WebSocket, code: number, reason: string): void {
    // A browser that closes without a status reports 1005. Reserved codes cannot be sent back, and
    // throwing here would leave the closing handshake unfinished.
    if (RESERVED_CLOSE_CODES.has(code)) {
      socket.close();
    } else {
      socket.close(code, reason);
    }
  }

  webSocketError(socket: WebSocket): void {
    socket.close(1011, "WebSocket error");
  }

  private readMessagesAfter(sequence: number): RealtimeEventMessage[] {
    return this.ctx.storage.sql
      .exec<Record<string, SqlStorageValue>>(
        "SELECT sequence, message_json FROM messages WHERE sequence > ? ORDER BY sequence ASC",
        sequence,
      )
      .toArray()
      .map((row) => {
        const stored = storedMessageRowSchema.parse(row);

        return realtimeEventMessageSchema.parse(JSON.parse(stored.message_json));
      });
  }
}
