import { afterEach, expect, it, vi } from "vitest";
import {
  createAuction,
  defaultAuctionInput,
  readAuction,
  requestDemoBidderSession,
  requestDemoSession,
} from "#/lib/auction-api";
import type { TestRoomConfig } from "#/lib/room-config";

const roomConfig: TestRoomConfig = {
  apiBaseUrl: "https://auction.test",
  auctionId: "camera",
  viewerToken: "viewer",
  sellerToken: "",
  bidderToken: "",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("rejects a failed HTTP response even when its body describes a valid demo session", async () => {
  const session = {
    ok: true,
    auctionId: "camera",
    expiresAt: 123456,
    sellerToken: "seller",
    bidderToken: "bidder",
    viewerToken: "viewer",
  };

  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(session, { status: 503 })));

  await expect(requestDemoSession("https://auction.test")).rejects.toMatchObject({ status: 503 });
});

const failureBody = (status: number, code: string) => ({
  ok: false,
  error: { status, code, message: "Not now" },
});

it("throws the body's status and code when a 2xx response carries an operation failure", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json(failureBody(409, "AUCTION_NOT_LIVE"))),
  );

  await expect(requestDemoBidderSession("https://auction.test", "demo-1")).rejects.toMatchObject({
    status: 409,
    code: "AUCTION_NOT_LIVE",
  });
});

it("keeps the HTTP status of a non-2xx operation failure", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json(failureBody(503, "UNAVAILABLE"), { status: 503 })),
  );

  await expect(readAuction(roomConfig, "token")).rejects.toMatchObject({
    status: 503,
    code: "UNAVAILABLE",
  });
});

it("reports HTTP_ERROR for a non-2xx response without an operation failure body", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>", { status: 502 })));

  await expect(readAuction(roomConfig, "token")).rejects.toMatchObject({
    status: 502,
    code: "HTTP_ERROR",
  });
});

it("does not turn an unreadable 2xx body into a failure result", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>", { status: 200 })));

  await expect(readAuction(roomConfig, "token")).rejects.toBeInstanceOf(SyntaxError);
});

it("creates the default lot with the seller token and the default input as the body", async () => {
  const sent: Array<RequestInit | undefined> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: URL, init?: RequestInit) => {
      sent.push(init);

      return Promise.resolve(new Response("{}", { status: 500 }));
    }),
  );
  await createAuction({ ...roomConfig, sellerToken: "seller" }).catch(() => null);
  expect(sent[0]?.method).toBe("PUT");
  expect(new Headers(sent[0]?.headers).get("Authorization")).toBe("Bearer seller");
  expect(JSON.parse(await new Response(sent[0]?.body).text())).toEqual(defaultAuctionInput);
});
