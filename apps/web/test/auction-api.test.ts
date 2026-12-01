import { afterEach, expect, it, vi } from "vitest";
import { requestDemoSession } from "@/lib/auction-api";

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
