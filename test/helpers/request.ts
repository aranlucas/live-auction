import { exports } from "cloudflare:workers";
import { actorHeaders } from "./auth";

// Kept apart from helpers/auth.ts, which Node-side config and scripts import and cannot load cloudflare:workers.
/** Sends a request through the Worker, adding a viewer token for auction routes that carry no credentials. */
export async function request(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);

  if (
    path.startsWith("/v1/auctions/") &&
    !headers.has("Authorization") &&
    !headers.has("Sec-WebSocket-Protocol")
  ) {
    const viewer = await actorHeaders("test-viewer", "viewer");
    headers.set("Authorization", viewer.Authorization);
  }

  return exports.default.fetch(new Request(`https://auction.test${path}`, { ...init, headers }));
}
