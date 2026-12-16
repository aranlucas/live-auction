import { attachmentSchema } from "@/fanout";
import { env, exports } from "cloudflare:workers";
import { runInDurableObject, evictDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";
import {
  auctionActionResultSchema,
  historyResultSchema,
  readResultSchema,
  realtimeMessageSchema,
} from "@/model";
import { fanoutShard } from "@/realtime-topology";
import { actorHeaders, websocketProtocols } from "@test/helpers/auth";

const sellerHeaders = async (): Promise<Record<string, string>> => ({
  "Content-Type": "application/json",
  ...(await actorHeaders("seller-integration", "seller")),
});

const commandHeaders = async (
  actorId: string,
  role: "seller" | "bidder",
  key: string,
): Promise<Record<string, string>> => ({
  "Content-Type": "application/json",
  ...(await actorHeaders(actorId, role, key)),
});

async function request(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);

  if (
    path.startsWith("/v1/auctions/") &&
    !headers.has("Authorization") &&
    !headers.has("Sec-WebSocket-Protocol")
  ) {
    const viewer = await actorHeaders("integration-viewer", "viewer");
    headers.set("Authorization", viewer.Authorization);
  }

  return exports.default.fetch(new Request(`https://auction.test${path}`, { ...init, headers }));
}

async function createDraft(id: string, title = "Integration camera"): Promise<Response> {
  return request(`/v1/auctions/${id}`, {
    method: "PUT",
    headers: await sellerHeaders(),
    body: JSON.stringify({
      title,
      currency: "USD",
      startPriceCents: 1_000,
      minIncrementCents: 100,
      durationSeconds: 60,
      antiSnipeWindowSeconds: 0,
      extensionSeconds: 0,
    }),
  });
}

async function createAndStart(id: string): Promise<void> {
  expect((await createDraft(id)).status).toBe(201);

  const started = await request(`/v1/auctions/${id}/start`, {
    method: "POST",
    headers: await commandHeaders("seller-integration", "seller", `start-${id}`),
  });

  expect(started.status).toBe(200);
}

async function placeBid(
  id: string,
  bidderId: string,
  amountCents: number,
  key: string,
): Promise<Response> {
  return request(`/v1/auctions/${id}/bids`, {
    method: "POST",
    headers: await commandHeaders(bidderId, "bidder", key),
    body: JSON.stringify({ amountCents }),
  });
}

function nextSocketMessage(socket: WebSocket): Promise<string> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for WebSocket message")),
      2_000,
    );

    socket.addEventListener(
      "message",
      (event) => {
        clearTimeout(timeout);
        resolve(String(event.data));
      },
      { once: true },
    );
  });
}

describe("Durable Object integration behavior", () => {
  it("initializes a cold object before concurrent creation RPCs", async () => {
    const id = "cold-start-concurrent-creation";
    const responses = await Promise.all(Array.from({ length: 4 }, () => createDraft(id)));

    const results = await Promise.all(
      responses.map(async (response) => auctionActionResultSchema.parse(await response.json())),
    );

    expect(responses.filter((response) => response.status === 201)).toHaveLength(1);
    expect(responses.filter((response) => response.status === 200)).toHaveLength(3);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(results.filter((result) => result.ok && !result.replayed)).toHaveLength(1);

    const history = historyResultSchema.parse(
      await (await request(`/v1/auctions/${id}/history`)).json(),
    );

    expect(history.ok && history.events.map((event) => event.sequence)).toEqual([1]);
  });

  it("rejects conflicting creation and isolates auction IDs", async () => {
    const id = "create-replay-integration";
    expect((await createDraft(id)).status).toBe(201);

    const conflict = auctionActionResultSchema.parse(
      await (await createDraft(id, "Different camera")).json(),
    );

    expect(conflict.ok).toBe(false);

    assert.equal(conflict.ok, false);
    expect(conflict.error.code).toBe("AUCTION_ALREADY_EXISTS");

    const other = readResultSchema.parse(
      await (await request("/v1/auctions/create-replay-integration-other")).json(),
    );

    expect(other.ok).toBe(false);

    assert.equal(other.ok, false);
    expect(other.error.code).toBe("AUCTION_NOT_FOUND");
  });

  it("persists state and ordered history across Durable Object eviction", async () => {
    const id = "eviction-persistence-integration";
    await createAndStart(id);
    expect((await placeBid(id, "bidder-a", 1_000, "eviction-bid-a")).status).toBe(200);
    expect((await placeBid(id, "bidder-b", 1_100, "eviction-bid-b")).status).toBe(200);

    await evictDurableObject(exports.Auction.getByName(id));

    const state = readResultSchema.parse(await (await request(`/v1/auctions/${id}`)).json());
    expect(state.ok).toBe(true);

    assert.equal(state.ok, true);
    expect(state.auction.currentPriceCents).toBe(1_100);
    expect(state.auction.leaderId).toBe("bidder-b");
    expect(state.auction.bidCount).toBe(2);

    const history = historyResultSchema.parse(
      await (await request(`/v1/auctions/${id}/history`)).json(),
    );

    expect(history.ok).toBe(true);

    assert.equal(history.ok, true);
    expect(history.events.map((event) => event.sequence)).toEqual([1, 2, 3, 4]);
  });

  it("delivers snapshots, events, and ping/pong across WebSocket hibernation", async () => {
    const id = "websocket-eviction-integration";
    await createAndStart(id);

    const response = await request(`/v1/auctions/${id}/events`, {
      headers: {
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": await websocketProtocols("socket-viewer", "viewer"),
      },
    });

    expect(response.status).toBe(101);
    expect(response.headers.get("Sec-WebSocket-Protocol")).toBe("auction.v1");
    const socket = response.webSocket;
    expect(socket).not.toBeNull();

    if (!socket) {
      return;
    }

    const snapshotMessage = nextSocketMessage(socket);
    socket.accept();
    const snapshot = realtimeMessageSchema.parse(JSON.parse(await snapshotMessage));
    expect(snapshot.type).toBe("auction.snapshot");
    expect(snapshot.auction.state).toBe("LIVE");

    await evictDurableObject(exports.Auction.getByName(id));

    await Promise.all(
      Array.from({ length: 4 }, (_, shard) =>
        evictDurableObject(exports.AuctionFanout.getByName(`${id}:${shard}`)),
      ),
    );

    const pong = nextSocketMessage(socket);
    socket.send("ping");
    expect(await pong).toBe("pong");

    const eventMessage = nextSocketMessage(socket);
    expect((await placeBid(id, "socket-bidder", 1_000, "socket-bid")).status).toBe(200);
    const event = realtimeMessageSchema.parse(JSON.parse(await eventMessage));
    expect(event.type).toBe("auction.event");

    assert.equal(event.type, "auction.event");
    expect(event.event.type).toBe("bid.accepted");
    expect(event.auction.leaderId).toBe("socket-bidder");

    socket.close(1000, "test complete");
  });

  it("resumes a WebSocket from an event sequence without a delivery gap", async () => {
    const id = "websocket-resume-integration";
    await createAndStart(id);
    expect((await placeBid(id, "resume-bidder", 1_000, "resume-bid")).status).toBe(200);

    const response = await request(`/v1/auctions/${id}/events?afterSequence=1`, {
      headers: {
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": await websocketProtocols("resume-viewer", "viewer"),
      },
    });

    expect(response.status).toBe(101);
    const socket = response.webSocket;
    expect(socket).not.toBeNull();

    if (!socket) {
      return;
    }

    const initial = nextSocketMessage(socket);
    socket.accept();
    const snapshot = realtimeMessageSchema.parse(JSON.parse(await initial));
    expect(snapshot.type).toBe("auction.snapshot");

    assert.equal(snapshot.type, "auction.snapshot");
    expect(snapshot.resyncRequired).toBe(false);
    expect(snapshot.events.map((event) => event.sequence)).toEqual([2, 3]);
    expect(snapshot.cursor).toBe(3);
    expect(snapshot.auction.version).toBe(3);

    const next = nextSocketMessage(socket);
    expect((await placeBid(id, "resume-bidder-2", 1_100, "resume-bid-2")).status).toBe(200);
    const event = realtimeMessageSchema.parse(JSON.parse(await next));
    expect(event.type).toBe("auction.event");

    assert.equal(event.type, "auction.event");
    expect(event.cursor).toBe(4);

    socket.close(1000, "resume complete");
  });

  it("paginates a strictly ordered event log", async () => {
    const id = "history-pagination-integration";
    await createAndStart(id);

    for (let index = 0; index < 5; index += 1) {
      expect(
        // oxlint-disable-next-line no-await-in-loop -- ordered integration steps require sequential awaits
        (await placeBid(id, `bidder-${index}`, 1_000 + index * 100, `page-bid-${index}`)).status,
      ).toBe(200);
    }

    const firstPage = historyResultSchema.parse(
      await (await request(`/v1/auctions/${id}/history?afterSequence=2&limit=2`)).json(),
    );

    const secondPage = historyResultSchema.parse(
      await (await request(`/v1/auctions/${id}/history?afterSequence=4&limit=10`)).json(),
    );

    expect(firstPage.ok && firstPage.events.map((event) => event.sequence)).toEqual([3, 4]);
    expect(secondPage.ok && secondPage.events.map((event) => event.sequence)).toEqual([5, 6, 7]);
  });

  it("cancels a live auction, removes its alarm, and rejects later bids", async () => {
    const id = "cancel-alarm-integration";
    await createAndStart(id);

    const cancelled = auctionActionResultSchema.parse(
      await (
        await request(`/v1/auctions/${id}/cancel`, {
          method: "POST",
          headers: await commandHeaders("seller-integration", "seller", "cancel-live"),
        })
      ).json(),
    );

    expect(cancelled.ok && cancelled.auction.state).toBe("CANCELLED");
    expect(await runDurableObjectAlarm(exports.Auction.getByName(id))).toBe(false);

    const late = auctionActionResultSchema.parse(
      await (await placeBid(id, "late-bidder", 1_000, "cancelled-late-bid")).json(),
    );

    expect(late.ok).toBe(false);

    assert.equal(late.ok, false);
    expect(late.error.code).toBe("AUCTION_NOT_LIVE");
  });

  it("serializes a burst of equal bids to one winner", async () => {
    const id = "burst-contention-integration";
    await createAndStart(id);

    const responses = await Promise.all(
      Array.from({ length: 32 }, (_, index) =>
        placeBid(id, `burst-bidder-${index}`, 1_000, `burst-key-${index}`),
      ),
    );

    expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
    expect(responses.filter((response) => response.status === 409)).toHaveLength(31);

    const state = readResultSchema.parse(await (await request(`/v1/auctions/${id}`)).json());
    expect(state.ok && state.auction.bidCount).toBe(1);
    expect(Array.from({ length: 32 }, (_, index) => `burst-bidder-${index}`)).toContain(
      state.ok && state.auction.leaderId,
    );
  });
});

it.each(["expiry", "revocation", "removal", "revoked-before-publish"])(
  "closes a hibernating socket on %s",
  async (reason) => {
    const id = "socket-" + reason;

    await createAndStart(id);

    const response = await request(`/v1/auctions/${id}/events`, {
      headers: {
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": await websocketProtocols("socket-viewer", "viewer"),
      },
    });

    const socket = response.webSocket;

    assert.ok(socket);
    const initial = nextSocketMessage(socket);
    socket.accept();
    await initial;
    const shard = exports.AuctionFanout.getByName(`${id}:${fanoutShard("socket-viewer")}`);
    await evictDurableObject(shard);
    expect(await runDurableObjectAlarm(shard)).toBe(true);
    expect(socket.readyState).toBe(WebSocket.OPEN);

    const closed = new Promise<number>((resolve) => {
      socket.addEventListener("close", (event) => resolve(event.code));
      socket.addEventListener("message", () => resolve(0));
    });

    if (reason === "revocation" || reason === "revoked-before-publish") {
      assert.ok(env.AUTH_DB);
      await env.AUTH_DB.prepare("DELETE FROM session WHERE id=?").bind("sid-socket-viewer").run();
    } else {
      await runInDurableObject(shard, (instance, state) => {
        const server = state.getWebSockets()[0];
        const attachment = attachmentSchema.parse(server.deserializeAttachment());

        if (reason === "expiry") {
          server.serializeAttachment({
            ...attachment,
            actor: { ...attachment.actor, expiresAt: Date.now() - 1 },
          });
        } else {
          Object.assign(instance, { env: { ...env, AUCTION_VIEWER_SUBS: "integration-viewer" } });
        }
      });
    }

    if (reason === "revoked-before-publish") {
      await placeBid(id, "socket-bidder", 1000, "post-logout");
    } else {
      await runDurableObjectAlarm(shard);
    }

    expect(await closed).toBe(1008);
  },
);
