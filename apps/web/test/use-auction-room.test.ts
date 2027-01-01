import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auctionViewSchema, type AuctionView } from "cloudflare-live-auction/model";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { toast } from "sonner";
import { AuctionRoomPage } from "#/components/auction-room-page";
import { useAuctionRoom } from "#/hooks/use-auction-room";
import { authClient } from "#/lib/auth-client";
import { type TestRoomConfig } from "#/lib/room-config";

const roomConfig: TestRoomConfig = {
  apiBaseUrl: "https://auction.test",
  auctionId: "camera",
  viewerToken: "local-test-token",
  sellerToken: "",
  bidderToken: "",
};

function auction(version: number, id = "camera"): AuctionView {
  return {
    id,
    sellerId: "seller",
    title: "Camera",
    currency: "USD",
    state: "LIVE",
    startPriceCents: 1000,
    currentPriceCents: version * 1000,
    nextMinimumBidCents: version * 1000 + 100,
    minIncrementCents: 100,
    leaderId: "bidder",
    bidCount: version - 1,
    version,
    durationSeconds: 60,
    antiSnipeWindowSeconds: 10,
    extensionSeconds: 10,
    startsAt: 1000,
    endsAt: 61000 + version * 1000,
    closedAt: null,
    winnerId: null,
  };
}

// The real hook and socket library run against these local transport adapters.
class ScriptedSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: ScriptedSocket[] = [];
  readyState = ScriptedSocket.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  send = vi.fn();

  constructor(
    readonly url: string,
    readonly protocols?: string | string[],
  ) {
    super();
    ScriptedSocket.instances.push(this);
  }

  open() {
    this.readyState = ScriptedSocket.OPEN;
    this.onopen?.(new Event("open"));
  }

  close() {
    this.readyState = ScriptedSocket.CLOSED;
  }

  receive<T>(value: T) {
    this.receiveText(JSON.stringify(value));
  }

  receiveText(data: string) {
    const event = new MessageEvent("message", { data });
    Object.defineProperty(event, "target", { value: this });
    this.onmessage?.(event);
  }

  snapshot(value: AuctionView) {
    this.receive({
      type: "auction.snapshot",
      auction: value,
      events: [],
      cursor: value.version,
      resyncRequired: false,
    });
  }
}

interface PendingRead {
  key: string | null;
  reject: (error: Error) => void;
  signal: AbortSignal | null | undefined;
  resolve: (response: Response) => void;
}

// A signed-in visitor on the real Better Auth client. The token is an unsigned local fixture; the
// page only decodes it, and its subject changes to replay the scheduled account-token refresh.
let signedIn = false;
let signOutStatus = 200;
let accountTokenSubject = "token-1";
let accountTokenStatus = 200;

const sessionBody = {
  session: {
    id: "session-1",
    userId: "account",
    token: "session-token",
    expiresAt: "2999-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  user: {
    id: "account",
    name: "Test Bidder",
    email: "bidder@example.test",
    emailVerified: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
};

const encodeSegment = (value: Record<string, string>) =>
  btoa(JSON.stringify(value)).replaceAll("=", "");

function accountToken(subject: string): string {
  return [
    encodeSegment({ alg: "none" }),
    encodeSegment({ sub: "account", aud: roomConfig.apiBaseUrl, jti: subject }),
    "signature",
  ].join(".");
}

let pending: PendingRead[];

let client: QueryClient;

let root: Root;

let container: HTMLDivElement;

let room: ReturnType<typeof useAuctionRoom>;

interface ProbeProps {
  config: TestRoomConfig;
}

function Probe({ config }: ProbeProps) {
  const currentRoom = useAuctionRoom(config);
  useEffect(() => {
    room = currentRoom;
  }, [currentRoom]);

  return createElement(
    "output",
    {
      "data-fetching": currentRoom.auctionQuery.isFetching,
      "data-error": currentRoom.auctionQuery.isError,
    },
    JSON.stringify(currentRoom.auction),
  );
}

async function flush() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

async function render(config = roomConfig) {
  await act(() => {
    root.render(createElement(QueryClientProvider, { client }, createElement(Probe, { config })));

    return Promise.resolve();
  });
  await flush();
}

async function complete(read: PendingRead, value: AuctionView) {
  await act(() => {
    read.resolve(Response.json({ ok: true, auction: value }));

    return Promise.resolve();
  });
  await flush();
}

function pendingResponse(init?: RequestInit) {
  return new Promise<Response>((resolve, reject) => {
    pending.push({
      signal: init?.signal,
      resolve,
      reject,
      key: new Headers(init?.headers).get("Idempotency-Key"),
    });
  });
}

function nextRead(): PendingRead {
  const read = pending.shift();

  if (!read) {
    throw new Error("Expected a pending auction read");
  }

  return read;
}

function latestSocket(): ScriptedSocket {
  const socket = ScriptedSocket.instances.at(-1);

  if (!socket) {
    throw new Error("Expected an auction socket");
  }

  return socket;
}

async function connect(version = 7) {
  await render();
  await complete(nextRead(), auction(version));
  await act(() => {
    latestSocket().open();

    return Promise.resolve();
  });

  return latestSocket();
}

async function snapshot(socket: ScriptedSocket, value: AuctionView) {
  await act(() => Promise.resolve(socket.snapshot(value)));
  await flush();
}

function visibleAuction(): AuctionView | null {
  return auctionViewSchema.nullable().parse(JSON.parse(container.textContent || "null"));
}

beforeEach(() => {
  signedIn = false;
  signOutStatus = 200;
  accountTokenSubject = "token-1";
  accountTokenStatus = 200;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WebSocket", ScriptedSocket);
  ScriptedSocket.instances = [];
  pending = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: URL, init?: RequestInit) => {
      const url = new URL(input, "http://localhost:3000");

      if (url.pathname === "/api/auth/get-session") {
        return Promise.resolve(Response.json(signedIn ? sessionBody : null));
      }

      if (url.pathname === "/api/auth/token") {
        return Promise.resolve(
          Response.json(
            { token: accountToken(accountTokenSubject) },
            { status: accountTokenStatus },
          ),
        );
      }

      if (url.pathname === "/api/auth/sign-out") {
        return Promise.resolve(
          signOutStatus === 200
            ? Response.json({ success: true })
            : Response.json({ message: "Too many sign-out attempts" }, { status: signOutStatus }),
        );
      }

      if (url.pathname.endsWith("/history")) {
        return Promise.resolve(Response.json({ ok: true, auction: auction(7), events: [] }));
      }

      // Intentionally allow replies after abort, to prove cancelled work cannot commit.
      return pendingResponse(init);
    }),
  );
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  container = document.createElement("div");
  document.body.insertAdjacentElement("beforeend", container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => Promise.resolve(root.unmount()));
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
});

const bidEvent = (sequence: number) => ({
  type: "bid.accepted" as const,
  sequence,
  actorId: "bidder",
  occurredAt: sequence,
  payload: { bidId: `bid-${sequence}`, amountCents: sequence * 1000, extended: false, endsAt: 1 },
});

const push = async (socket: ScriptedSocket, sequence: number) => {
  await act(() =>
    Promise.resolve(
      socket.receive({
        type: "auction.event",
        auction: auction(sequence),
        event: bidEvent(sequence),
        cursor: sequence,
      }),
    ),
  );
  await flush();
};

const sequences = () => room.events.map((event) => event.sequence);

const history = (version: number) =>
  Response.json({
    ok: true,
    auction: auction(version),
    events: Array.from({ length: version }, (_, index) => bidEvent(index + 1)),
  });

// Serves history through `reply` and leaves every other read pending, as the default stub does.
function serveHistory(reply: (init?: RequestInit) => Promise<Response>) {
  const read = vi.fn(reply);
  vi.stubGlobal(
    "fetch",
    vi.fn((input: URL, init?: RequestInit) =>
      new URL(input).pathname.endsWith("/history") ? read(init) : pendingResponse(init),
    ),
  );

  return read;
}

describe("useAuctionRoom live ledger", () => {
  it("shows consecutive pushed bids without reading history again", async () => {
    const read = serveHistory(() => Promise.resolve(history(3)));
    const socket = await connect(3);
    const before = read.mock.calls.length;
    await push(socket, 4);
    await push(socket, 5);
    await push(socket, 5);
    expect(sequences()).toEqual([1, 2, 3, 4, 5]);
    expect(read.mock.calls.length).toBe(before);
  });

  it("reads history to fill the gap when a pushed bid skips a sequence", async () => {
    let version = 3;
    serveHistory(() => Promise.resolve(history(version)));
    const socket = await connect(3);
    version = 5;
    await push(socket, 5);
    expect(sequences()).toEqual([1, 2, 3, 4, 5]);
  });

  it("keeps a pushed bid when an older history read finishes after it", async () => {
    const read = serveHistory(() => Promise.resolve(history(3)));
    const socket = await connect(3);
    read.mockImplementation(pendingResponse);
    const poll = room.historyQuery.refetch();
    await push(socket, 4);
    nextRead().resolve(history(3));
    await act(() => poll);
    await flush();
    expect(sequences()).toEqual([1, 2, 3, 4]);
  });

  it("keeps a bid pushed between the two reads of a long history", async () => {
    let version = 150;
    let socket: ScriptedSocket | null = null;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL, init?: RequestInit) => {
        const url = new URL(input);

        if (!url.pathname.endsWith("/history")) {
          return pendingResponse(init);
        }

        const after = Number(url.searchParams.get("afterSequence"));

        if (after > 0 && socket) {
          version = 151;
          await push(socket, 151);
        }

        return Response.json({
          ok: true,
          auction: auction(version),
          events: Array.from({ length: version }, (_, index) => bidEvent(index + 1))
            .slice(after)
            .slice(0, 100),
        });
      }),
    );
    const connected = await connect(150);
    await flush();
    expect(sequences().at(-1)).toBe(150);

    socket = connected;
    await act(() => room.historyQuery.refetch());
    await flush();
    expect(sequences().at(-1)).toBe(151);
  });
});

describe("useAuctionRoom snapshot ordering", () => {
  it("shows recent activity after the first hundred auction events", async () => {
    const latestEvent = {
      type: "bid.accepted",
      sequence: 150,
      actorId: "latest-bidder",
      occurredAt: 150,
      payload: { bidId: "bid-150", amountCents: 15000, extended: false, endsAt: 999999 },
    };

    const historyReads: URL[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: URL) => {
        const url = new URL(input);

        if (!url.pathname.endsWith("/history")) {
          return Promise.resolve(Response.json({ ok: true, auction: auction(150) }));
        }

        historyReads.push(url);

        return Promise.resolve(
          Response.json({
            ok: true,
            auction: auction(150),
            events: url.searchParams.get("afterSequence") === "50" ? [latestEvent] : [],
          }),
        );
      }),
    );
    await render();
    await flush();
    expect(room.events).toContainEqual(latestEvent);
    expect(historyReads.length).toBeLessThanOrEqual(2);
  });

  it("shows the final ledger when a closing snapshot overtakes the first history read", async () => {
    const live = {
      ...auction(3),
      leaderId: "alice",
      bidCount: 1,
      currentPriceCents: 1000,
      nextMinimumBidCents: 1100,
    };

    const closed: AuctionView = {
      ...live,
      version: 4,
      state: "CLOSED",
      closedAt: live.endsAt,
      winnerId: "alice",
    };

    const close = {
      sequence: 4,
      type: "auction.closed",
      actorId: "system",
      occurredAt: live.endsAt,
      payload: { winnerId: "alice", amountCents: 1000 },
    };

    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json({ ok: true, auction: live }))
      .mockImplementationOnce((_input, init) => pendingResponse(init))
      .mockImplementation(() =>
        Promise.resolve(Response.json({ ok: true, auction: closed, events: [close] })),
      );

    await render();
    const delayed = nextRead();
    const socket = latestSocket();
    await act(() => Promise.resolve(socket.open()));
    await snapshot(socket, closed);
    delayed.resolve(Response.json({ ok: true, auction: live, events: [] }));
    await flush();
    expect(visibleAuction()).toEqual(closed);
    expect(room.events).toEqual([close]);
  });

  it("keeps a newer socket price and deadline after a delayed HTTP response", async () => {
    const socket = await connect();
    const poll = room.auctionQuery.refetch();
    await snapshot(socket, auction(8));
    await complete(nextRead(), auction(7));
    await poll;
    expect(visibleAuction()).toEqual(auction(8));
    expect(container.querySelector("output")?.dataset.fetching).toBe("false");
  });

  it("rejects conflicting socket snapshots at the same version", async () => {
    const socket = await connect(9);
    await snapshot(socket, { ...auction(9), currentPriceCents: 1000, endsAt: 1000 });
    expect(visibleAuction()).toEqual(auction(9));
  });

  it("repairs missed fanout with a later read and never reopens a cancelled auction", async () => {
    const socket = await connect();
    const poll = room.auctionQuery.refetch();
    const cancelled: AuctionView = { ...auction(10), state: "CANCELLED" };
    await complete(nextRead(), cancelled);
    await poll;
    await snapshot(socket, auction(9));
    expect(visibleAuction()).toEqual(cancelled);
  });

  it.each([
    ["auction", { ...roomConfig, auctionId: "watch" }, "watch"],
    ["API origin", { ...roomConfig, apiBaseUrl: "https://other.test" }, "camera"],
  ])("does not replay a retained socket snapshot when switching %s", async (_, config, id) => {
    const oldSocket = await connect();
    await snapshot(oldSocket, auction(20));
    await render(config);
    expect(visibleAuction()).toBeNull();
    await complete(nextRead(), auction(1, id));
    expect(visibleAuction()).toEqual(auction(1, id));
    await snapshot(oldSocket, auction(21));
    expect(visibleAuction()).toEqual(auction(1, id));
  });

  it("reconnects before accepting messages for already cached credentials", async () => {
    const oldSocket = await connect();
    expect(oldSocket.protocols).toEqual(["auction.v1", "auth.local-test-token"]);
    const nextConfig = { ...roomConfig, viewerToken: "cached-local-token" };
    client.setQueryData(
      ["auction", nextConfig.apiBaseUrl, nextConfig.auctionId, nextConfig.viewerToken],
      { ok: true, auction: auction(1) },
    );
    await render(nextConfig);
    expect(ScriptedSocket.instances).toHaveLength(2);
    expect(latestSocket().protocols).toEqual(["auction.v1", "auth.cached-local-token"]);
    expect(oldSocket.readyState).toBe(ScriptedSocket.CLOSED);
    await snapshot(oldSocket, auction(50));
    expect(visibleAuction()).toEqual(auction(1));
  });

  it("ignores malformed and heartbeat messages", async () => {
    const socket = await connect();
    await act(() => {
      socket.receiveText("pong");
      socket.receive({ type: "auction.snapshot", auction: { version: 99 } });

      return Promise.resolve();
    });
    await flush();
    expect(visibleAuction()).toEqual(auction(7));
  });

  it("ignores a valid snapshot for another auction on the current socket", async () => {
    const socket = await connect();
    await snapshot(socket, auction(50, "another-auction"));
    expect(visibleAuction()).toEqual(auction(7));
  });

  it("preserves socket progress on cancellation and ignores the aborted HTTP reply", async () => {
    const socket = await connect();
    const poll = room.auctionQuery.refetch();
    const cancelledRead = nextRead();
    await snapshot(socket, auction(8));
    await act(() => client.cancelQueries({ queryKey: ["auction"] }));
    expect(cancelledRead.signal?.aborted).toBe(true);
    await complete(cancelledRead, auction(99));
    await poll;
    expect(visibleAuction()).toEqual(auction(8));
    const nextPoll = room.auctionQuery.refetch();
    await complete(nextRead(), auction(9));
    await nextPoll;
    expect(visibleAuction()).toEqual(auction(9));
  });

  it("aborts reads on room changes without writing the late result into the new room", async () => {
    await connect();
    const poll = room.auctionQuery.refetch();
    const oldRead = nextRead();
    await render({ ...roomConfig, auctionId: "watch" });
    expect(oldRead.signal?.aborted).toBe(true);
    await complete(nextRead(), auction(1, "watch"));
    await complete(oldRead, auction(99));
    await poll;
    expect(visibleAuction()).toEqual(auction(1, "watch"));
  });

  it("keeps the last snapshot on HTTP failure and advances on the next successful read", async () => {
    const socket = await connect();
    const poll = room.auctionQuery.refetch();
    await snapshot(socket, auction(8));
    await act(async () => {
      nextRead().resolve(
        Response.json({
          ok: false,
          error: { status: 503, code: "UNAVAILABLE", message: "Retry" },
        }),
      );
      await poll;
    });
    await flush();
    expect(visibleAuction()).toEqual(auction(8));
    expect(container.querySelector("output")?.dataset.error).toBe("true");
    const nextPoll = room.auctionQuery.refetch();
    await complete(nextRead(), auction(9));
    await nextPoll;
    expect(visibleAuction()).toEqual(auction(9));
  });
});

async function retryLostBid(original: PendingRead) {
  expect(original.key).toBeTruthy();
  original.reject(new TypeError("Lost response"));
  await act(async () => {
    await vi.waitFor(() => expect(pending).toHaveLength(1));
  });

  const retry = nextRead();
  expect(retry.key).toBe(original.key);
  expect(container.querySelector(".bid-receipt")?.textContent).toBe("Bid pending · $71");

  return retry;
}

describe("late bid replies", () => {
  it.each(["accepted", "rejected", "replayed"])(
    "keeps the winning bid and bidding closed after a delayed %s bid",
    async (outcome) => {
      client.setQueryData(
        ["room-config"],
        JSON.stringify({ ...roomConfig, bidderToken: "test-bidder" }),
      );

      const page = createElement(AuctionRoomPage, {
        routeAuctionId: roomConfig.auctionId,
        routeApiBaseUrl: roomConfig.apiBaseUrl,
      });

      const router = createRouter({
        routeTree: createRootRoute({ component: () => page }),
        history: createMemoryHistory(),
      });

      await router.load();

      await act(() => {
        root.render(
          createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })),
        );

        return Promise.resolve();
      });
      await complete(nextRead(), auction(7));
      const socket = latestSocket();

      await act(() => {
        socket.open();
        container.querySelector<HTMLButtonElement>(".bid-button")?.click();

        return Promise.resolve();
      });
      let bid = nextRead();
      const receipt = () => container.querySelector(".bid-receipt")?.textContent;
      await vi.waitFor(async () => {
        await flush();
        expect(receipt()).toBe("Bid pending · $71");
      });

      if (outcome === "replayed") {
        bid = await retryLostBid(bid);
      }

      const previousToasts = toast.getHistory().length;

      const closed: AuctionView = {
        ...auction(10),
        state: "CLOSED",
        leaderId: "winner",
        winnerId: "winner",
        closedAt: 71000,
      };

      await snapshot(socket, closed);
      expect(container.querySelector(".state-label")?.textContent).toBe("CLOSED");

      if (outcome !== "rejected") {
        const accepted = { ...auction(8), currentPriceCents: 7100, nextMinimumBidCents: 7200 };

        bid.resolve(
          Response.json({
            ok: true,
            auction: accepted,
            replayed: outcome === "replayed",
            event: {
              type: "bid.accepted",
              sequence: 8,
              actorId: "bidder",
              occurredAt: 5000,
              payload: {
                bidId: "bid-8",
                amountCents: 7100,
                extended: false,
                endsAt: accepted.endsAt,
              },
            },
          }),
        );
        await flush();
        await complete(nextRead(), accepted);
      } else {
        bid.resolve(
          Response.json(
            { ok: false, error: { status: 409, code: "BID_TOO_LOW", message: "Outbid" } },
            { status: 409 },
          ),
        );
      }

      await vi.waitFor(async () => {
        await flush();
        expect(receipt()).toContain(outcome === "rejected" ? "Bid rejected" : "Bid accepted");
      });
      expect(toast.getHistory().slice(previousToasts)).toMatchObject([
        outcome !== "rejected"
          ? { type: "success", title: "bid.accepted" }
          : { type: "error", title: "BID_TOO_LOW: Outbid" },
      ]);
      expect(container.querySelector(".state-label")?.textContent).toBe("CLOSED");
      expect(receipt()).toBe(
        outcome === "rejected"
          ? "Bid rejected · $71 · Outbid"
          : "Bid accepted · $71 · Event #8 · Outbid",
      );
      expect(container.querySelector(".current-price strong")?.textContent).toBe("$100");
      expect(container.querySelector(".current-price em")?.textContent).toBe("winner");
      expect(container.querySelector<HTMLButtonElement>(".bid-button")?.disabled).toBe(true);
    },
  );
});

async function renderRoomPage(routeApiBaseUrl = roomConfig.apiBaseUrl) {
  const page = createElement(AuctionRoomPage, {
    routeAuctionId: roomConfig.auctionId,
    routeApiBaseUrl,
  });

  const router = createRouter({
    routeTree: createRootRoute({ component: () => page }),
    history: createMemoryHistory(),
  });

  await router.load();

  await act(() => {
    root.render(
      createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })),
    );

    return Promise.resolve();
  });
}

const openSocket = () =>
  act(() => {
    latestSocket().open();

    return Promise.resolve();
  });

function customBidInput(): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(".custom-bid input");

  if (!input) {
    throw new Error("Expected the custom bid field");
  }

  return input;
}

async function loseBidReplies() {
  await act(() => {
    container.querySelector<HTMLButtonElement>(".bid-button")?.click();

    return Promise.resolve();
  });
  const lost = nextRead();
  lost.reject(new TypeError("Lost response"));
  await act(async () => {
    await vi.waitFor(() => expect(pending).toHaveLength(1));
  });

  return { key: lost.key, retry: nextRead() };
}

const failed = (status: number, code: string) =>
  Response.json({ ok: false, error: { status, code, message: "Not now" } }, { status });

const receiptText = () => container.querySelector(".bid-receipt")?.textContent;

async function type(input: HTMLInputElement, value: string) {
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));

    return Promise.resolve();
  });
}

const withBidder = () =>
  client.setQueryData(
    ["room-config"],
    JSON.stringify({ ...roomConfig, viewerToken: "", bidderToken: "test-bidder" }),
  );

describe("seller countdown", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps close disabled through the last millisecond and after an extension", async () => {
    const deadline = 68_000;
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(deadline - 250);
    client.setQueryData(
      ["room-config"],
      JSON.stringify({ ...roomConfig, sellerToken: "test-seller" }),
    );
    await renderRoomPage();
    await complete(nextRead(), { ...auction(7), endsAt: deadline });
    await openSocket();

    const countdown = () => container.querySelector(".countdown-ring time")?.textContent;
    const close = container.querySelector<HTMLButtonElement>(".seller-actions button");
    expect(countdown()).toBe("00:01");
    expect(close?.disabled).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(countdown()).toBe("00:00");
    expect(close?.disabled).toBe(false);

    await snapshot(latestSocket(), { ...auction(8), endsAt: deadline + 10_000 });
    expect(countdown()).toBe("00:10");
    expect(close?.disabled).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_999);
    });
    expect(countdown()).toBe("00:01");
    expect(close?.disabled).toBe(true);
  });
});

describe("custom bid field", () => {
  it("keeps an amount the bidder typed when someone else raises the minimum", async () => {
    withBidder();
    await renderRoomPage();
    await complete(nextRead(), auction(7));
    await openSocket();
    expect(customBidInput().value).toBe("71.00");
    await type(customBidInput(), "500");
    await snapshot(latestSocket(), auction(8));
    expect(container.querySelector(".minimum-line strong")?.textContent).toBe("$81");
    expect(customBidInput().value).toBe("500");
  });

  it("follows the minimum while the field still holds the suggested amount", async () => {
    withBidder();
    await renderRoomPage();
    await complete(nextRead(), auction(7));
    await openSocket();
    await snapshot(latestSocket(), auction(8));
    expect(customBidInput().value).toBe("81.00");
  });

  it("raises a typed amount that the new minimum has overtaken", async () => {
    withBidder();
    await renderRoomPage();
    await complete(nextRead(), auction(7));
    await openSocket();
    await type(customBidInput(), "72");
    await snapshot(latestSocket(), auction(8));
    expect(customBidInput().value).toBe("81.00");
  });
});

describe("unconfirmed bid", () => {
  it.each([
    [401, "UNAUTHENTICATED"],
    [429, "RATE_LIMITED"],
  ])("stays unconfirmed when its retry is refused with %i", async (status, code) => {
    withBidder();
    await renderRoomPage();
    await complete(nextRead(), auction(7));
    await openSocket();
    const { key, retry } = await loseBidReplies();
    retry.resolve(failed(status, code));
    await vi.waitFor(async () => {
      await flush();
      expect(receiptText()).toBe("Bid pending · $71Retry confirmation");
    });

    // The same refusal on a manual retry says no more about the first request than before.
    const confirm = async (response: Response) => {
      await act(() => {
        container.querySelector<HTMLButtonElement>(".bid-receipt button")?.click();

        return Promise.resolve();
      });
      const again = nextRead();
      expect(again.key).toBe(key);
      again.resolve(response);
    };

    await confirm(failed(status, code));
    await vi.waitFor(async () => {
      await flush();
      expect(receiptText()).toBe("Bid pending · $71Retry confirmation");
    });

    await confirm(failed(409, "BID_TOO_LOW"));
    await vi.waitFor(async () => {
      await flush();
      expect(receiptText()).toBe("Bid rejected · $71 · Not now");
    });
  });

  it("is rejected when the first request is rate limited", async () => {
    withBidder();
    await renderRoomPage();
    await complete(nextRead(), auction(7));
    await openSocket();
    await act(() => {
      container.querySelector<HTMLButtonElement>(".bid-button")?.click();

      return Promise.resolve();
    });
    nextRead().resolve(failed(429, "RATE_LIMITED"));
    await vi.waitFor(async () => {
      await flush();
      expect(receiptText()).toBe("Bid rejected · $71 · Not now");
    });
  });
});

// The Better Auth client caches the session between tests; this makes it read the stubbed one again.
const reloadSession = () => authClient.$store.notify("$sessionSignal");

describe("signed-in account", () => {
  afterEach(async () => {
    signedIn = false;
    await act(() => {
      reloadSession();

      return Promise.resolve();
    });
  });

  it("keeps the room, typed amount and unconfirmed bid receipt when the token refreshes", async () => {
    signedIn = true;
    reloadSession();
    await renderRoomPage();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    await complete(nextRead(), auction(7));
    await openSocket();
    await act(() => {
      container.querySelector<HTMLButtonElement>(".bid-button")?.click();

      return Promise.resolve();
    });
    const bid = nextRead();
    await type(customBidInput(), "700");
    await vi.waitFor(async () => {
      await flush();
      expect(container.querySelector(".bid-receipt")?.textContent).toBe("Bid pending · $71");
    });
    // The bid is retried once automatically; losing both replies leaves it unconfirmed.
    bid.reject(new TypeError("Lost response"));
    await act(async () => {
      await vi.waitFor(() => expect(pending).toHaveLength(1));
    });
    nextRead().reject(new TypeError("Lost response"));
    await vi.waitFor(async () => {
      await flush();
      expect(container.querySelector(".bid-receipt")?.textContent).toContain("Retry confirmation");
    });

    accountTokenSubject = "token-2";
    await act(() => client.refetchQueries({ queryKey: ["account-token"] }));
    await flush();

    expect(container.querySelector("#auction-title")?.textContent).toBe("Camera");
    expect(customBidInput().value).toBe("700");
    expect(container.querySelector(".bid-receipt")?.textContent).toContain("Retry confirmation");
  });

  it("replaces the account token before it expires when one refresh fails", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });

    try {
      signedIn = true;
      reloadSession();
      await renderRoomPage();
      await vi.waitFor(() => expect(pending).toHaveLength(1));
      await complete(nextRead(), auction(7));

      accountTokenStatus = 503;
      await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
      await flush();
      expect(container.querySelector(".error-banner")?.textContent).toContain("HTTP 503");

      accountTokenStatus = 200;
      accountTokenSubject = "token-2";
      await act(() => vi.advanceTimersByTimeAsync(4 * 60_000));
      await flush();
      expect(latestSocket().protocols).toContain(`auth.${accountToken("token-2")}`);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells the user when sign-out fails and keeps them signed in", async () => {
    signedIn = true;
    signOutStatus = 429;
    reloadSession();
    await renderRoomPage();
    await flush();

    const signOut = [...container.querySelectorAll("button")].find((button) =>
      button.textContent.includes("Sign out"),
    );

    expect(signOut).toBeDefined();

    const previousToasts = toast.getHistory().length;
    await act(() => {
      signOut?.click();

      return Promise.resolve();
    });
    await vi.waitFor(() =>
      expect(toast.getHistory().slice(previousToasts)).toMatchObject([
        { type: "error", title: "Too many sign-out attempts" },
      ]),
    );
    expect(container.textContent).toContain("Sign out");
  });
});
