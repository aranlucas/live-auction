import type { z } from "zod";
import {
  auctionActionSuccessSchema,
  createAuctionInputSchema,
  demoBidderSessionSuccessSchema,
  demoSessionSuccessSchema,
  historySuccessSchema,
  operationFailureSchema,
  readSuccessSchema,
  type AuctionActionSuccess,
  type CreateAuctionInput,
  type HistoryResult,
  type ReadResult,
} from "cloudflare-live-auction/model";

import type { TestRoomConfig } from "./room-config";

export const defaultAuctionInput: CreateAuctionInput = createAuctionInputSchema.parse({
  title: "Vintage Leica M3",
  currency: "USD",
  startPriceCents: 10_000,
  minIncrementCents: 1_000,
  durationSeconds: 300,
  antiSnipeWindowSeconds: 10,
  extensionSeconds: 10,
});

function apiEndpoint(apiBaseUrl: string, path: string): URL {
  const base = apiBaseUrl.endsWith("/") ? apiBaseUrl : `${apiBaseUrl}/`;

  return new URL(path.replace(/^\//, ""), base);
}

export class AuctionApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Throws an AuctionApiError for any failure body or non-2xx response, so callers see successes only. */
async function readResponse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const body: unknown = await (response.ok ? response.json() : response.json().catch(() => null));
  const failure = operationFailureSchema.safeParse(body);

  if (failure.success) {
    const { code, message, status } = failure.data.error;
    throw new AuctionApiError(response.ok ? status : response.status, code, message);
  }

  if (!response.ok) {
    throw new AuctionApiError(
      response.status,
      "HTTP_ERROR",
      `The auction API returned HTTP ${response.status}.`,
    );
  }

  return schema.parse(body);
}

function endpoint(config: TestRoomConfig, path = ""): URL {
  return apiEndpoint(
    config.apiBaseUrl,
    `v1/auctions/${encodeURIComponent(config.auctionId)}${path}`,
  );
}

export async function requestDemoSession(apiBaseUrl: string): Promise<TestRoomConfig> {
  const response = await fetch(apiEndpoint(apiBaseUrl, "/v1/demo-session"), {
    method: "POST",
  });

  const result = await readResponse(response, demoSessionSuccessSchema);

  return {
    apiBaseUrl,
    auctionId: result.auctionId,
    sellerToken: result.sellerToken,
    bidderToken: result.bidderToken,
    viewerToken: result.viewerToken,
  };
}

export async function requestDemoBidderSession(
  apiBaseUrl: string,
  auctionId: string,
): Promise<TestRoomConfig> {
  const response = await fetch(
    apiEndpoint(apiBaseUrl, `/v1/demo-session/${encodeURIComponent(auctionId)}/bidder`),
    { method: "POST" },
  );

  const result = await readResponse(response, demoBidderSessionSuccessSchema);

  return {
    apiBaseUrl,
    auctionId: result.auctionId,
    sellerToken: "",
    bidderToken: result.bidderToken,
    viewerToken: "",
  };
}

async function request<T>(
  schema: z.ZodType<T>,
  url: URL,
  token: string,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(url, { ...init, headers });

  return readResponse(response, schema);
}

export function readAuction(
  config: TestRoomConfig,
  token: string,
  signal?: AbortSignal,
): Promise<ReadResult> {
  return request(readSuccessSchema, endpoint(config), token, { signal });
}

/** The API returns at most this many events per history read. */
export const HISTORY_LIMIT = 100;

export async function readHistory(
  config: TestRoomConfig,
  token: string,
  signal?: AbortSignal,
): Promise<HistoryResult> {
  const url = endpoint(config, "/history");
  url.searchParams.set("afterSequence", "0");
  url.searchParams.set("limit", String(HISTORY_LIMIT));

  const result = await request(historySuccessSchema, url, token, { signal });

  if (result.auction.version > HISTORY_LIMIT) {
    url.searchParams.set("afterSequence", String(result.auction.version - HISTORY_LIMIT));

    const latest = await request(historySuccessSchema, url, token, { signal });

    // This page ends at the version the first read saw. Report that version, so a bid accepted
    // between the two reads is not taken as already listed.
    return { ...latest, auction: result.auction };
  }

  return result;
}

export function createAuction(config: TestRoomConfig): Promise<AuctionActionSuccess> {
  return request(auctionActionSuccessSchema, endpoint(config), config.sellerToken, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(defaultAuctionInput),
  });
}

export function command(
  config: TestRoomConfig,
  action: "start" | "close" | "cancel",
): Promise<AuctionActionSuccess> {
  return request(auctionActionSuccessSchema, endpoint(config, `/${action}`), config.sellerToken, {
    method: "POST",
    headers: { "Idempotency-Key": `${action}-${crypto.randomUUID()}` },
  });
}

export function placeBid(
  config: TestRoomConfig,
  amountCents: number,
  idempotencyKey: string,
): Promise<AuctionActionSuccess> {
  return request(auctionActionSuccessSchema, endpoint(config, "/bids"), config.bidderToken, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({ amountCents }),
  });
}

export function realtimeUrl(config: TestRoomConfig): string {
  const url = endpoint(config, "/events");
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  return url.toString();
}

export function bestReadToken(config: TestRoomConfig): string {
  return config.viewerToken || config.bidderToken || config.sellerToken;
}

export function errorMessage(cause: unknown): string {
  if (cause instanceof AuctionApiError) {
    return `${cause.code}: ${cause.message}`;
  }

  return cause instanceof Error ? cause.message : "The request failed";
}
