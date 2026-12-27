import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { authenticate } from "@/auth";
import assert from "node:assert/strict";
import { env, exports } from "cloudflare:workers";
import { listDurableObjectIds, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  auctionActionResultSchema,
  demoBidderSessionResultSchema,
  demoSessionResultSchema,
  historyResultSchema,
  operationFailureSchema,
  readResultSchema,
  type AuctionActionResult,
  type ReadResult,
} from "@/model";
import { actorHeaders, tokenFor } from "@test/helpers/auth";
import { request } from "@test/helpers/request";

async function createAndStart(id: string, overrides: Record<string, number> = {}): Promise<void> {
  const create = await request(`/v1/auctions/${id}`, {
    method: "PUT",
    headers: await actorHeaders("seller-1", "seller"),
    body: JSON.stringify({
      title: "Vintage camera",
      currency: "USD",
      startPriceCents: 1_000,
      minIncrementCents: 100,
      durationSeconds: 60,
      antiSnipeWindowSeconds: 10,
      extensionSeconds: 10,
      ...overrides,
    }),
  });

  expect(create.status).toBe(201);

  const start = await request(`/v1/auctions/${id}/start`, {
    method: "POST",
    headers: await actorHeaders("seller-1", "seller", `start-${id}`),
  });

  expect(start.status).toBe(200);
}

async function readActionResult(response: Response): Promise<AuctionActionResult> {
  return auctionActionResultSchema.parse(await response.json());
}

async function readAuction(response: Response): Promise<ReadResult> {
  return readResultSchema.parse(await response.json());
}

const closeRequest = async (id: string, key: string) =>
  readActionResult(
    await request(`/v1/auctions/${id}/close`, {
      method: "POST",
      headers: await actorHeaders("seller-1", "seller", key),
    }),
  );

describe("live auction API", () => {
  it("rejects bids whose next minimum would exceed safe integer cents without changing history", async () => {
    const id = "safe-integer-bid-limit";
    await createAndStart(id);

    const oversized = await request(`/v1/auctions/${id}/bids`, {
      method: "POST",
      headers: await actorHeaders("bidder-limit", "bidder", "overflow-bid"),
      body: JSON.stringify({ amountCents: Number.MAX_SAFE_INTEGER - 99 }),
    });

    expect(oversized.status).toBe(409);
    const rejected = operationFailureSchema.parse(await oversized.json());
    expect(rejected.error.code).toBe("BID_TOO_HIGH");

    const history = historyResultSchema.parse(
      await (await request(`/v1/auctions/${id}/history`)).json(),
    );

    assert.equal(history.ok, true);
    expect(history.auction.bidCount).toBe(0);
    expect(history.auction.currentPriceCents).toBeNull();
    expect(history.auction.version).toBe(2);
    expect(history.events.map((event) => event.type)).toEqual([
      "auction.created",
      "auction.started",
    ]);

    const boundary = await request(`/v1/auctions/${id}/bids`, {
      method: "POST",
      headers: await actorHeaders("bidder-limit", "bidder", "overflow-bid"),
      body: JSON.stringify({ amountCents: Number.MAX_SAFE_INTEGER - 100 }),
    });

    expect(boundary.status).toBe(200);
    const accepted = await readActionResult(boundary);
    assert.equal(accepted.ok, true);
    expect(accepted.auction.currentPriceCents).toBe(Number.MAX_SAFE_INTEGER - 100);
    expect(accepted.auction.nextMinimumBidCents).toBe(Number.MAX_SAFE_INTEGER);
    expect(accepted.auction.bidCount).toBe(1);
  });

  it("allows the configured web app to make credentialed API requests", async () => {
    const response = await exports.default.fetch(
      new Request("https://auction.test/v1/auctions/browser-room", {
        method: "OPTIONS",
        headers: {
          Origin: "https://live-auction.localhost",
          "Access-Control-Request-Method": "PUT",
          "Access-Control-Request-Headers": "authorization,content-type,idempotency-key",
        },
      }),
    );

    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://live-auction.localhost",
    );
    expect(response.headers.get("Access-Control-Allow-Methods")).toContain("PUT");
    expect(response.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
    expect(response.headers.get("Access-Control-Expose-Headers")).toBe("X-Request-Id");

    const disallowed = await exports.default.fetch(
      new Request("https://auction.test/v1/auctions/browser-room", {
        method: "OPTIONS",
        headers: {
          Origin: "https://attacker.test",
          "Access-Control-Request-Method": "GET",
        },
      }),
    );

    expect(disallowed.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const demoPreflight = await exports.default.fetch(
      new Request("https://auction.test/v1/demo-session", {
        method: "OPTIONS",
        headers: {
          Origin: "https://live-auction.localhost",
          "Access-Control-Request-Method": "POST",
        },
      }),
    );

    expect(demoPreflight.status).toBe(204);
    expect(demoPreflight.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://live-auction.localhost",
    );
  });

  it("creates a short-lived demo room whose tokens cannot cross auction boundaries", async () => {
    const sessionResponse = await request("/v1/demo-session", {
      method: "POST",
    });

    expect(sessionResponse.status).toBe(201);
    expect(sessionResponse.headers.get("Cache-Control")).toBe("no-store");
    const session = demoSessionResultSchema.parse(await sessionResponse.json());
    assert.equal(session.ok, true);

    expect(session.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1_000) + 14 * 60);

    const create = await request(`/v1/auctions/${session.auctionId}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${session.sellerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Scoped demo camera",
        currency: "USD",
        startPriceCents: 1_000,
        minIncrementCents: 100,
        durationSeconds: 60,
        antiSnipeWindowSeconds: 10,
        extensionSeconds: 10,
      }),
    });

    expect(create.status).toBe(201);

    const draftJoinResponse = await request(`/v1/demo-session/${session.auctionId}/bidder`, {
      method: "POST",
    });

    expect(draftJoinResponse.status).toBe(409);
    const draftJoin = demoBidderSessionResultSchema.parse(await draftJoinResponse.json());
    assert.equal(draftJoin.ok, false);
    expect(draftJoin.error.code).toBe("DEMO_AUCTION_NOT_LIVE");

    const start = await request(`/v1/auctions/${session.auctionId}/start`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.sellerToken}`,
        "Idempotency-Key": "start-scoped-demo",
      },
    });

    expect(start.status).toBe(200);

    const openingBid = await request(`/v1/auctions/${session.auctionId}/bids`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.bidderToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "opening-demo-bid",
      },
      body: JSON.stringify({ amountCents: 1_000 }),
    });

    expect(openingBid.status).toBe(200);
    assert.equal(auctionActionResultSchema.parse(await openingBid.json()).ok, true);

    const [firstBidder, secondBidder] = await Promise.all(
      [0, 1].map(async () => {
        const response = await request(`/v1/demo-session/${session.auctionId}/bidder`, {
          method: "POST",
        });

        expect(response.status).toBe(201);

        return demoBidderSessionResultSchema.parse(await response.json());
      }),
    );

    assert.equal(firstBidder.ok, true);
    assert.equal(secondBidder.ok, true);

    expect(firstBidder.bidderId).not.toBe(secondBidder.bidderId);

    for (const [index, bidder] of [firstBidder, secondBidder].entries()) {
      // oxlint-disable-next-line no-await-in-loop -- each guest bid must beat the previous one
      const guestBid = await request(`/v1/auctions/${session.auctionId}/bids`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bidder.bidderToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `guest-bid-${index}`,
        },
        body: JSON.stringify({ amountCents: 1_100 + index * 100 }),
      });

      expect(guestBid.status).toBe(200);
      // oxlint-disable-next-line no-await-in-loop -- see above
      assert.equal(auctionActionResultSchema.parse(await guestBid.json()).ok, true);
    }

    const objectsBeforeMismatch = await listDurableObjectIds(env.AUCTIONS);

    const mismatch = await request("/v1/auctions/a-different-demo-room", {
      headers: { Authorization: `Bearer ${session.viewerToken}` },
    });

    expect(mismatch.status).toBe(403);
    const failure = operationFailureSchema.parse(await mismatch.json());
    expect(failure.error.code).toBe("AUCTION_SCOPE_MISMATCH");
    expect(await listDurableObjectIds(env.AUCTIONS)).toHaveLength(objectsBeforeMismatch.length);
  });

  it("does not mint demo bidders for an auction created by an ordinary seller", async () => {
    const auctionId = "demo-untrusted-seller";
    await createAndStart(auctionId);

    const response = await request(`/v1/demo-session/${auctionId}/bidder`, {
      method: "POST",
    });

    expect(response.status).toBe(404);
    const result = demoBidderSessionResultSchema.parse(await response.json());
    assert.equal(result.ok, false);
    expect(result.error.code).toBe("DEMO_AUCTION_NOT_FOUND");
  });

  it("validates path, query, and body inputs at the Hono edge", async () => {
    const badId = await request("/v1/auctions/not%20safe");
    expect(badId.status).toBe(400);

    const badBody = await request("/v1/auctions/invalid-body", {
      method: "PUT",
      headers: await actorHeaders("seller-1", "seller"),
      body: JSON.stringify({
        title: "Camera",
        currency: "usd",
        startPriceCents: 1_000,
        minIncrementCents: 100,
        durationSeconds: 60,
        antiSnipeWindowSeconds: 10,
        extensionSeconds: 0,
        unexpected: true,
      }),
    });

    expect(badBody.status).toBe(400);

    const malformedJson = await request("/v1/auctions/malformed-json", {
      method: "PUT",
      headers: await actorHeaders("seller-1", "seller"),
      body: "{",
    });

    expect(malformedJson.status).toBe(400);

    const oversizedBody = await request("/v1/auctions/oversized-body", {
      method: "PUT",
      headers: await actorHeaders("seller-1", "seller"),
      body: JSON.stringify({ title: "x".repeat(17_000) }),
    });

    expect(oversizedBody.status).toBe(413);

    await createAndStart("invalid-query");
    const badQuery = await request("/v1/auctions/invalid-query/history?limit=101");
    expect(badQuery.status).toBe(400);
  });

  it("runs the create, start, bid, replay, and history flow", async () => {
    const id = "happy-path";
    await createAndStart(id);

    const bidResponse = await request(`/v1/auctions/${id}/bids`, {
      method: "POST",
      headers: await actorHeaders("bidder-1", "bidder", "bid-1"),
      body: JSON.stringify({ amountCents: 1_000 }),
    });

    expect(bidResponse.status).toBe(200);
    const bid = await readActionResult(bidResponse);
    assert.equal(bid.ok, true);

    expect(bid.auction.currentPriceCents).toBe(1_000);
    expect(bid.auction.nextMinimumBidCents).toBe(1_100);
    expect(bid.auction.leaderId).toBe("bidder-1");
    expect(bid.replayed).toBe(false);

    const newerBid = await readActionResult(
      await request(`/v1/auctions/${id}/bids`, {
        method: "POST",
        headers: await actorHeaders("bidder-2", "bidder", "bid-2"),
        body: JSON.stringify({ amountCents: 1_100 }),
      }),
    );

    expect(newerBid.ok && newerBid.auction.currentPriceCents).toBe(1_100);

    const replay = await readActionResult(
      await request(`/v1/auctions/${id}/bids`, {
        method: "POST",
        headers: await actorHeaders("bidder-1", "bidder", "bid-1"),
        body: JSON.stringify({ amountCents: 1_000 }),
      }),
    );

    assert.equal(replay.ok, true);
    expect(replay.replayed).toBe(true);
    expect(replay.event.sequence).toBe(bid.event.sequence);
    expect(replay.auction.currentPriceCents).toBe(1_000);
    expect(replay.auction.bidCount).toBe(1);

    const current = await readAuction(await request(`/v1/auctions/${id}`));
    expect(current.ok && current.auction.currentPriceCents).toBe(1_100);

    const historyResponse = await request(`/v1/auctions/${id}/history?afterSequence=0`);
    expect(historyResponse.status).toBe(200);
    const history = historyResultSchema.parse(await historyResponse.json());
    expect(history.ok && history.events).toHaveLength(4);
  });

  it("rejects a low bid and reuse of an idempotency key with a new amount", async () => {
    const id = "bid-validation";
    await createAndStart(id);

    const low = await readActionResult(
      await request(`/v1/auctions/${id}/bids`, {
        method: "POST",
        headers: await actorHeaders("bidder-1", "bidder", "low"),
        body: JSON.stringify({ amountCents: 999 }),
      }),
    );

    assert.equal(low.ok, false);
    expect(low.error.code).toBe("BID_TOO_LOW");

    await request(`/v1/auctions/${id}/bids`, {
      method: "POST",
      headers: await actorHeaders("bidder-1", "bidder", "stable-key"),
      body: JSON.stringify({ amountCents: 1_000 }),
    });

    const reused = await readActionResult(
      await request(`/v1/auctions/${id}/bids`, {
        method: "POST",
        headers: await actorHeaders("bidder-1", "bidder", "stable-key"),
        body: JSON.stringify({ amountCents: 1_500 }),
      }),
    );

    assert.equal(reused.ok, false);
    expect(reused.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("rejects a bid from the auction's seller even with a bidder token", async () => {
    const id = "seller-self-bid";
    await createAndStart(id);

    // createAndStart creates the auction as seller-1; the same subject now holds a bidder token.
    const selfBid = await request(`/v1/auctions/${id}/bids`, {
      method: "POST",
      headers: await actorHeaders("seller-1", "bidder", "self-bid"),
      body: JSON.stringify({ amountCents: 1_000 }),
    });

    expect(selfBid.status).toBe(403);
    const rejected = operationFailureSchema.parse(await selfBid.json());
    expect(rejected.error.code).toBe("SELLER_CANNOT_BID");

    const history = historyResultSchema.parse(
      await (await request(`/v1/auctions/${id}/history`)).json(),
    );

    assert.equal(history.ok, true);
    expect(history.auction.bidCount).toBe(0);
    expect(history.auction.leaderId).toBeNull();
    expect(history.events.map((event) => event.type)).toEqual([
      "auction.created",
      "auction.started",
    ]);

    // Only the seller is blocked: another bidder can still open at the start price.
    const opening = await readActionResult(
      await request(`/v1/auctions/${id}/bids`, {
        method: "POST",
        headers: await actorHeaders("bidder-1", "bidder", "opening-bid"),
        body: JSON.stringify({ amountCents: 1_000 }),
      }),
    );

    assert.equal(opening.ok, true);
    expect(opening.auction.leaderId).toBe("bidder-1");
  });

  it("extends a deadline for a last-second bid", async () => {
    const id = "anti-snipe";
    await createAndStart(id, {
      durationSeconds: 5,
      antiSnipeWindowSeconds: 10,
      extensionSeconds: 15,
    });
    const before = await readAuction(await request(`/v1/auctions/${id}`));
    assert.equal(before.ok, true);
    assert.ok(before.auction.endsAt !== null);

    const accepted = await readActionResult(
      await request(`/v1/auctions/${id}/bids`, {
        method: "POST",
        headers: await actorHeaders("bidder-1", "bidder", "extend-1"),
        body: JSON.stringify({ amountCents: 1_000 }),
      }),
    );

    assert.equal(accepted.ok, true);
    expect(accepted.auction.endsAt).toBe(before.auction.endsAt + 15_000);
    await runInDurableObject(exports.Auction.getByName(id), async (_instance, state) => {
      expect(await state.storage.getAlarm()).toBe(accepted.auction.endsAt);
    });
  });

  it("closes an overdue lot with its winner when the seller cancels before the alarm", async () => {
    const id = "overdue-cancel";
    await createAndStart(id);
    const stub = exports.Auction.getByName(id);
    const accepted = await stub.placeBid("alice", "winning-bid", 1_000);
    assert.equal(accepted.ok, true);

    await runInDurableObject(stub, async (_instance, state) => {
      state.storage.sql.exec("UPDATE auction SET ends_at = ?", Date.now() - 1);
      await state.storage.setAlarm(Date.now() + 60_000);
    });

    const response = await request(`/v1/auctions/${id}/cancel`, {
      method: "POST",
      headers: await actorHeaders("seller-1", "seller", "late-cancel"),
    });

    expect(response.status).toBe(409);
    expect(await readActionResult(response)).toMatchObject({ error: { code: "AUCTION_ENDED" } });
    await runInDurableObject(stub, async (_instance, state) => {
      expect(await state.storage.getAlarm()).toBeNull();
    });

    const history = await stub.getHistory(3, 100);
    assert.equal(history.ok, true);
    expect(history.auction).toMatchObject({ state: "CLOSED", winnerId: "alice" });
    expect(history.events).toMatchObject([
      { type: "auction.closed", payload: { winnerId: "alice", amountCents: 1_000 } },
    ]);
  });

  it("replays a seller close with the same key and does not store a replay for a system close", async () => {
    const sellerClose = "seller-close-replay";
    await createAndStart(sellerClose);
    const sellerStub = exports.Auction.getByName(sellerClose);
    await runInDurableObject(sellerStub, (_instance, state) => {
      state.storage.sql.exec("UPDATE auction SET ends_at = ?", Date.now() - 1);

      return Promise.resolve();
    });

    const first = await closeRequest(sellerClose, "close-key");
    assert.equal(first.ok, true);
    assert.equal(first.replayed, false);
    const replay = await closeRequest(sellerClose, "close-key");
    assert.equal(replay.ok, true);
    assert.equal(replay.replayed, true);
    expect(replay.event).toEqual(first.event);
    const other = await closeRequest(sellerClose, "another-key");
    assert.equal(other.ok, false);
    expect(other.error.code).toBe("ALREADY_CLOSED");

    const systemClose = "system-close-no-replay";
    await createAndStart(systemClose);
    const systemStub = exports.Auction.getByName(systemClose);
    await runInDurableObject(systemStub, (_instance, state) => {
      state.storage.sql.exec("UPDATE auction SET ends_at = ?", Date.now() - 1);

      return Promise.resolve();
    });
    const read = await systemStub.getAuction();
    assert.equal(read.ok, true);
    expect(read.auction.state).toBe("CLOSED");
    const afterSystem = await closeRequest(systemClose, "close-key");
    assert.equal(afterSystem.ok, false);
    expect(afterSystem.error.code).toBe("ALREADY_CLOSED");
  });

  it("stores no replay record when a late bid triggers the close", async () => {
    const id = "late-bid-close-no-replay";
    await createAndStart(id);
    const stub = exports.Auction.getByName(id);
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec("UPDATE auction SET ends_at = ?", Date.now() - 1);

      return Promise.resolve();
    });

    const late = await stub.placeBid("late-bidder", "late-key", 1_000);
    assert.equal(late.ok, false);
    expect(late.error.code).toBe("AUCTION_ENDED");
    const again = await stub.placeBid("late-bidder", "late-key", 1_000);
    assert.equal(again.ok, false);
    expect(again.error.code).toBe("AUCTION_NOT_LIVE");
    const history = await stub.getHistory(0, 100);
    assert.equal(history.ok, true);
    expect(history.events.map((event) => event.type)).toEqual([
      "auction.created",
      "auction.started",
      "auction.closed",
    ]);
  });

  it("replays an accepted bid before lazily closing an overdue auction", async () => {
    const id = "late-idempotent-retry";
    await createAndStart(id);

    const original = await readActionResult(
      await request(`/v1/auctions/${id}/bids`, {
        method: "POST",
        headers: await actorHeaders("retry-bidder", "bidder", "stable-retry"),
        body: JSON.stringify({ amountCents: 1_000 }),
      }),
    );

    const stub = exports.Auction.getByName(id);
    await runInDurableObject(stub, async (_instance, state) => {
      state.storage.sql.exec("UPDATE auction SET ends_at = ?", Date.now() - 1);
      await state.storage.setAlarm(Date.now() + 60_000);
    });

    const replayResponse = await request(`/v1/auctions/${id}/bids`, {
      method: "POST",
      headers: await actorHeaders("retry-bidder", "bidder", "stable-retry"),
      body: JSON.stringify({ amountCents: 1_000 }),
    });

    expect(replayResponse.status).toBe(200);
    const replay = await readActionResult(replayResponse);
    expect(replay.ok && replay.replayed).toBe(true);

    assert.equal(replay.ok, true);
    assert.equal(original.ok, true);
    expect(replay.auction).toEqual(original.auction);

    const newLateBid = await readActionResult(
      await request(`/v1/auctions/${id}/bids`, {
        method: "POST",
        headers: await actorHeaders("late-bidder", "bidder", "new-late-command"),
        body: JSON.stringify({ amountCents: 2_000 }),
      }),
    );

    assert.equal(newLateBid.ok, false);
    expect(["AUCTION_ENDED", "AUCTION_NOT_LIVE"]).toContain(newLateBid.error.code);
  });

  it("preserves the prior leader and exactly one close on resume after two deadline bids", async () => {
    const id = "deadline-resume";
    await createAndStart(id, { antiSnipeWindowSeconds: 0, extensionSeconds: 0 });
    const stub = exports.Auction.getByName(id);
    const accepted = await stub.placeBid("alice", "prior-bid", 1_000);
    assert.equal(accepted.ok, true);
    const deadline = accepted.auction.endsAt;
    assert.ok(deadline);

    await runInDurableObject(stub, async (instance) => {
      const clock = vi.spyOn(Date, "now").mockReturnValue(deadline);

      try {
        const results = await Promise.all([
          instance.placeBid("bob", "bob-at-end", 1_200),
          instance.placeBid("alice", "alice-at-end", 1_300),
        ]);

        expect(results.map((result) => result.ok)).toEqual([false, false]);
      } finally {
        clock.mockRestore();
      }
    });

    const final = await stub.getAuction();
    assert.equal(final.ok, true);
    expect(final.auction).toMatchObject({
      state: "CLOSED",
      winnerId: "alice",
      currentPriceCents: 1_000,
      closedAt: deadline,
      version: 4,
    });

    const history = await stub.getHistory(0, 100);
    assert.equal(history.ok, true);
    expect(history.events.map((event) => event.type)).toEqual([
      "auction.created",
      "auction.started",
      "bid.accepted",
      "auction.closed",
    ]);
    expect(history.events.at(-1)?.payload).toEqual({ winnerId: "alice", amountCents: 1_000 });

    const resume = await stub.getRealtimeBootstrap(3);
    assert.equal(resume.ok, true);
    expect(resume.message.auction).toEqual(final.auction);
    expect(resume.message.events).toEqual(history.events.slice(3));
  });

  it("closes exactly once when the alarm runs and rejects late bids", async () => {
    const id = "alarm-close";
    await createAndStart(id);
    await request(`/v1/auctions/${id}/bids`, {
      method: "POST",
      headers: await actorHeaders("winner", "bidder", "winning-bid"),
      body: JSON.stringify({ amountCents: 1_000 }),
    });

    const stub = exports.Auction.getByName(id);
    await runInDurableObject(stub, async (_instance, state) => {
      state.storage.sql.exec("UPDATE auction SET ends_at = ?", Date.now() - 1);
      await state.storage.setAlarm(Date.now() + 60_000);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    const state = await readAuction(await request(`/v1/auctions/${id}`));
    assert.equal(state.ok, true);

    expect(state.auction.state).toBe("CLOSED");
    expect(state.auction.winnerId).toBe("winner");
    const closedVersion = state.auction.version;

    expect(await runDurableObjectAlarm(stub)).toBe(false);
    const after = await readAuction(await request(`/v1/auctions/${id}`));

    assert.equal(after.ok, true);
    expect(after.auction.version).toBe(closedVersion);

    const late = await readActionResult(
      await request(`/v1/auctions/${id}/bids`, {
        method: "POST",
        headers: await actorHeaders("late", "bidder", "late-bid"),
        body: JSON.stringify({ amountCents: 2_000 }),
      }),
    );

    assert.equal(late.ok, false);
    expect(late.error.code).toBe("AUCTION_NOT_LIVE");
  });

  it("requires roles and prevents a seller from closing early", async () => {
    const id = "authorization";
    await createAndStart(id);

    const unauthenticated = await exports.default.fetch(
      new Request(`https://auction.test/v1/auctions/${id}/bids`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "missing-user",
        },
        body: JSON.stringify({ amountCents: 1_000 }),
      }),
    );

    expect(unauthenticated.status).toBe(401);

    const wrongRole = await request(`/v1/auctions/${id}/close`, {
      method: "POST",
      headers: await actorHeaders("bidder-1", "bidder", "wrong-role"),
    });

    expect(wrongRole.status).toBe(403);

    const missingIdempotencyKey = await request(`/v1/auctions/${id}/close`, {
      method: "POST",
      headers: await actorHeaders("seller-1", "seller"),
    });

    expect(missingIdempotencyKey.status).toBe(400);

    const earlyClose = await readActionResult(
      await request(`/v1/auctions/${id}/close`, {
        method: "POST",
        headers: await actorHeaders("seller-1", "seller", "too-soon"),
      }),
    );

    assert.equal(earlyClose.ok, false);
    expect(earlyClose.error.code).toBe("AUCTION_NOT_ENDED");
  });

  it("rejects forged identity before allocating an auction object", async () => {
    const objectsBefore = await listDurableObjectIds(env.AUCTIONS);

    const forged = await exports.default.fetch(
      new Request("https://auction.test/v1/auctions/forged-missing", {
        headers: {
          "X-User-Id": "seller-1",
          "X-User-Role": "seller",
        },
      }),
    );

    expect(forged.status).toBe(401);
    expect(await listDurableObjectIds(env.AUCTIONS)).toHaveLength(objectsBefore.length);

    const wrongIssuer = await tokenFor("seller-1", "seller", {
      issuer: "https://attacker.test",
    });

    const invalidJwt = await exports.default.fetch(
      new Request("https://auction.test/v1/auctions/forged-missing", {
        headers: { Authorization: `Bearer ${wrongIssuer}` },
      }),
    );

    expect(invalidJwt.status).toBe(401);
    expect(await listDurableObjectIds(env.AUCTIONS)).toHaveLength(objectsBefore.length);
  });

  it("keeps the request ID and error code on authentication and routing failures", async () => {
    const requestId = crypto.randomUUID();

    const unauthenticated = await exports.default.fetch(
      new Request("https://auction.test/v1/auctions/any", {
        headers: { "X-Request-Id": requestId },
      }),
    );

    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get("X-Request-Id")).toBe(requestId);
    expect(operationFailureSchema.parse(await unauthenticated.json()).error.code).toBe(
      "UNAUTHENTICATED",
    );

    const stranger = await exports.default.fetch(
      new Request("https://auction.test/v1/auctions/any", {
        headers: {
          Authorization: (await actorHeaders("not-listed", "viewer")).Authorization,
          "X-Request-Id": requestId,
        },
      }),
    );

    expect(stranger.status).toBe(403);
    expect(stranger.headers.get("X-Request-Id")).toBe(requestId);
    expect(operationFailureSchema.parse(await stranger.json()).error.code).toBe(
      "NOT_A_PARTICIPANT",
    );

    const missing = await exports.default.fetch(
      new Request("https://auction.test/nowhere", { headers: { "X-Request-Id": requestId } }),
    );

    expect(missing.status).toBe(404);
    expect(missing.headers.get("X-Request-Id")).toBe(requestId);
  });

  it("returns request correlation and generated OpenAPI", async () => {
    const requestId = crypto.randomUUID();

    const health = await request("/health", {
      headers: { "X-Request-Id": requestId },
    });

    expect(health.headers.get("X-Request-Id")).toBe(requestId);

    const document = z
      .object({
        openapi: z.string(),
        paths: z.record(z.string(), z.json()),
        components: z.object({
          schemas: z.record(z.string(), z.json()),
          securitySchemes: z.record(z.string(), z.json()),
        }),
      })
      .parse(await (await request("/openapi.json")).json());

    expect(document.openapi).toBe("3.1.0");
    expect(document.paths["/v1/auctions/{auctionId}/bids"]).toBeDefined();
    expect(document.paths["/v1/demo-session"]).toBeDefined();
    expect(document.paths["/v1/demo-session/{auctionId}/bidder"]).toBeDefined();
    expect(document.components.schemas.AuctionEvent).toBeDefined();
    expect(document.components.schemas.AuctionActionSuccess).toBeDefined();
    expect(document.components.securitySchemes.bearerAuth).toBeDefined();
  });

  it("enforces database invariants", async () => {
    const id = "schema-invariants";
    await createAndStart(id);
    await runInDurableObject(exports.Auction.getByName(id), (_instance, state) => {
      expect(() => state.storage.sql.exec("UPDATE auction SET start_price_cents = 0")).toThrow(
        /auction invariant violated/,
      );
    });
  });
});

it("rejects unlisted accounts even with a seller claim", async () => {
  const result = await request("/v1/auctions/restricted", {
    headers: await actorHeaders("outsider", "seller"),
  });

  expect(result.status).toBe(403);
});

it("only the creator can close a lot, even among listed sellers", async () => {
  await createAndStart("ownership");
  await Promise.all(
    ["seller-integration", "test-viewer"].map(async (subject) => {
      const response = await request("/v1/auctions/ownership/close", {
        method: "POST",
        headers: await actorHeaders(subject, "seller", "other-close"),
      });

      expect(response.status).toBe(403);
    }),
  );
});

it("rejects expired account credentials even for a listed seller", async () => {
  const token = await tokenFor("seller-1", "seller", { expiresAt: 1 });

  const response = await request("/v1/auctions/expired", {
    headers: { Authorization: `Bearer ${token}` },
  });

  expect(response.status).toBe(401);
});

it("rejects the same seller and bidder token after sign-out deletes its session", async () => {
  assert.ok(env.AUTH_DB);
  const headers = await actorHeaders("seller-1", "seller");

  await createAndStart("logout");
  expect((await request("/v1/auctions/logout", { headers })).status).toBe(200);
  await env.AUTH_DB.prepare("DELETE FROM session WHERE id=?").bind("sid-seller-1").run();
  expect((await request("/v1/auctions/logout", { headers })).status).toBe(401);
});

it("rejects ES256 even if the matching public key is advertised", async () => {
  const key = await generateKeyPair("ES256");

  const token = await new SignJWT({ sid: "sid-seller-1" })
    .setSubject("seller-1")
    .setProtectedHeader({ alg: "ES256" })
    .setIssuer("https://auction.test")
    .setAudience("live-auction-test")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(key.privateKey);

  const req = new Request("https://auction.test", {
    headers: { Authorization: "Bearer " + token },
  });

  await expect(
    authenticate(req, {
      ...env,
      ACCOUNT_TOKEN_JWKS: JSON.stringify({ keys: [await exportJWK(key.publicKey)] }),
    }),
  ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
});

it.each(["expired", "relinked"])("denies a still-valid JWT for a %s session", async (reason) => {
  assert.ok(env.AUTH_DB);

  const headers = await actorHeaders("seller-1", "seller");

  const change =
    reason === "expired"
      ? "UPDATE session SET expiresAt=1 WHERE id=?"
      : "UPDATE session SET userId='bidder-1' WHERE id=?";

  await env.AUTH_DB.prepare(change).bind("sid-seller-1").run();
  expect((await request("/v1/auctions/session-check", { headers })).status).toBe(401);
});

// An invalid token reads as UNAUTHENTICATED only once the key URL has been accepted.
it.each([
  ["http://web.live-auction.localhost:4000", "UNAUTHENTICATED"],
  ["http://web.example.test", "AUTH_CONFIGURATION_ERROR"],
  ["http://localhost.example.test", "AUTH_CONFIGURATION_ERROR"],
])("signing keys from %s: %s", async (web, code) => {
  const req = new Request("https://api.example.test", {
    headers: { Authorization: "Bearer not-a-token" },
  });

  await expect(
    authenticate(req, {
      ACCOUNT_TOKEN_ISSUER: web,
      ACCOUNT_TOKEN_AUDIENCE: "https://api.example.test",
      ACCOUNT_TOKEN_JWKS_URL: `${web}/api/auth/jwks`,
    }),
  ).rejects.toMatchObject({ code });
});
