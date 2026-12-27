import { useMemo } from "react";
import { z } from "zod";
import { replaceEqualDeep, useQuery, useQueryClient } from "@tanstack/react-query";
// The package's public entry point is CommonJS and Vite 8/Rolldown currently wraps its default
// export as a namespace in production. Use the package's named compiled modules until it publishes
// an ESM export map; this keeps both Vite and TypeScript on the maintained library implementation.
import { ReadyState } from "react-use-websocket/dist/lib/constants.js";
import { useWebSocket } from "react-use-websocket/dist/lib/use-websocket.js";
import {
  historyResultSchema,
  realtimeMessageSchema,
  readResultSchema,
  type AuctionEvent,
  type HistoryResult,
  type RealtimeMessage,
} from "cloudflare-live-auction/model";
import {
  AUCTION_SUBPROTOCOL,
  AUTH_SUBPROTOCOL_PREFIX,
  HEARTBEAT_PING,
  HEARTBEAT_PONG,
} from "cloudflare-live-auction/realtime-protocol";
import {
  bestReadToken,
  HISTORY_LIMIT,
  readAuction,
  readHistory,
  realtimeUrl,
} from "#/lib/auction-api";

import type { TestRoomConfig } from "#/lib/room-config";

const connectionLabels: Record<ReadyState, string> = {
  [ReadyState.CONNECTING]: "Connecting",
  [ReadyState.OPEN]: "Connected",
  [ReadyState.CLOSING]: "Closing",
  [ReadyState.CLOSED]: "Disconnected",
  [ReadyState.UNINSTANTIATED]: "Token needed",
};

/** Applies a pushed event to the cached ledger, or returns null when only a read can fill the gap. */
function applyToHistory(
  history: HistoryResult | undefined,
  message: RealtimeMessage,
): HistoryResult | null {
  if (!history?.ok || message.type !== "auction.event") {
    return null;
  }

  const latest = history.events.at(-1)?.sequence ?? 0;

  if (message.event.sequence <= latest) {
    return history;
  }

  if (message.event.sequence !== latest + 1) {
    return null;
  }

  return {
    ok: true,
    auction: message.auction,
    events: [...history.events, message.event].slice(-HISTORY_LIMIT),
  };
}

export function useAuctionRoom(config: TestRoomConfig) {
  const queryClient = useQueryClient();
  const readToken = bestReadToken(config);

  const queryKey = useMemo(
    () => ["auction", config.apiBaseUrl, config.auctionId, readToken] as const,
    [config.apiBaseUrl, config.auctionId, readToken],
  );

  const historyKey = useMemo(
    () => ["auction-history", config.apiBaseUrl, config.auctionId, readToken] as const,
    [config.apiBaseUrl, config.auctionId, readToken],
  );

  const auctionQuery = useQuery({
    queryKey,
    queryFn: ({ signal }) => readAuction(config, readToken, signal),
    structuralSharing: (previous, incoming) => {
      const current = readResultSchema.safeParse(previous);
      const next = readResultSchema.parse(incoming);

      return current.success &&
        current.data.ok &&
        next.ok &&
        current.data.auction.id === next.auction.id &&
        current.data.auction.version >= next.auction.version
        ? previous
        : incoming;
    },
    // A credential refresh, such as the account token's, changes the key. Keep showing the same
    // room meanwhile; a different API or auction never shows the previous room.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === config.apiBaseUrl &&
      previousQuery.queryKey[2] === config.auctionId
        ? previous
        : undefined,
    enabled: Boolean(readToken && config.auctionId),
    refetchInterval: 10_000,
  });

  const auctionState = auctionQuery.data?.ok && auctionQuery.data.auction.state;

  const historyQuery = useQuery({
    // A reconnect can change state while the first history read is still in flight.
    // Keep the final ledger separate from reads started while bidding was live.
    queryKey: [...historyKey, auctionState],
    queryFn: ({ signal }) => readHistory(config, readToken, signal),
    // A read that started before a pushed event must not remove that event from the ledger.
    structuralSharing: (previous, incoming) => {
      const current = historyResultSchema.safeParse(previous);
      const next = historyResultSchema.parse(incoming);

      return current.success &&
        current.data.ok &&
        next.ok &&
        current.data.auction.version > next.auction.version
        ? previous
        : replaceEqualDeep(previous, incoming);
    },
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === config.apiBaseUrl &&
      previousQuery.queryKey[2] === config.auctionId &&
      previousQuery.queryKey[4] === auctionState
        ? previous
        : undefined,
    enabled: Boolean(readToken && config.auctionId && auctionQuery.data?.ok),
    refetchInterval: 15_000,
  });

  const socketUrl = useMemo(
    () => (readToken && config.auctionId && auctionQuery.data?.ok ? realtimeUrl(config) : null),
    [auctionQuery.data?.ok, config, readToken],
  );

  // The socket library keys connections by URL, not protocols. A URL function also
  // changes identity when credentials change, including when the next query is cached.
  const socketEndpoint = useMemo(
    () => (readToken && socketUrl ? () => socketUrl : null),
    [socketUrl, readToken],
  );

  const { readyState, getWebSocket } = useWebSocket(socketEndpoint, {
    onMessage: (message) => {
      const socket = getWebSocket();

      const payload = z.string().safeParse(message.data);

      if (message.target !== socket || socket?.readyState !== ReadyState.OPEN || !payload.success) {
        return;
      }

      let value: unknown;

      try {
        value = JSON.parse(payload.data);
      } catch {
        return;
      }

      const parsed = realtimeMessageSchema.safeParse(value);

      if (!parsed.success || parsed.data.auction.id !== config.auctionId) {
        return;
      }

      queryClient.setQueryData(
        queryKey,
        readResultSchema.parse({ ok: true, auction: parsed.data.auction }),
      );

      // Refetching on every event would make each bid cost one or two API reads per viewer.
      const ledgerKey = [...historyKey, parsed.data.auction.state];

      const history = applyToHistory(
        queryClient.getQueryData<HistoryResult>(ledgerKey),
        parsed.data,
      );

      if (history) {
        queryClient.setQueryData(ledgerKey, history);
      } else {
        queryClient.invalidateQueries({ queryKey: ledgerKey }).catch(globalThis.reportError);
      }
    },
    protocols: readToken
      ? [AUCTION_SUBPROTOCOL, `${AUTH_SUBPROTOCOL_PREFIX}${readToken}`]
      : undefined,
    shouldReconnect: () => true,
    reconnectAttempts: 20,
    reconnectInterval: (attempt) => Math.min(500 * 2 ** attempt, 10_000),
    retryOnError: true,
    heartbeat: {
      message: HEARTBEAT_PING,
      returnMessage: HEARTBEAT_PONG,
      interval: 20_000,
      timeout: 30_000,
    },
  });

  const events: AuctionEvent[] = historyQuery.data?.ok ? historyQuery.data.events : [];

  return {
    auctionQuery,
    historyQuery,
    auction: auctionQuery.data?.ok ? auctionQuery.data.auction : null,
    events,
    connectionLabel: connectionLabels[readyState],
    connected: readyState === ReadyState.OPEN,
  };
}
