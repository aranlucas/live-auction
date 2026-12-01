export const AUCTION_SUBPROTOCOL = "auction.v1";

export const AUTH_SUBPROTOCOL_PREFIX = "auth.";

export const HEARTBEAT_PING = "ping";

export const HEARTBEAT_PONG = "pong";

export function parseWebSocketProtocols(header: string | null): string[] {
  return (header ?? "")
    .split(",")
    .map((protocol) => protocol.trim())
    .filter(Boolean);
}
