import type { z } from "zod";
import {
  auctionActionResultSchema,
  createAuctionInputSchema,
  demoBidderSessionResultSchema,
  demoSessionResultSchema,
  historyResultSchema,
  operationFailureSchema,
  readResultSchema,
  type AuctionActionResult,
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

async function readResponse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  if (response.ok) {
    return schema.parse(await response.json());
  }

  const failure = operationFailureSchema.safeParse(await response.json().catch(() => null));

  if (failure.success) {
    const { code, message } = failure.data.error;
    throw new AuctionApiError(response.status, code, message);
  }

  throw new AuctionApiError(
    response.status,
    "HTTP_ERROR",
    `The auction API returned HTTP ${response.status}.`,
  );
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

  const result = await readResponse(response, demoSessionResultSchema);

  if (!result.ok) {
    throw new AuctionApiError(result.error.status, result.error.code, result.error.message);
  }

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

  const result = await readResponse(response, demoBidderSessionResultSchema);

  if (!result.ok) {
    throw new AuctionApiError(result.error.status, result.error.code, result.error.message);
  }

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
  const result = await readResponse(response, schema);
  const failure = operationFailureSchema.safeParse(result);

  if (failure.success) {
    throw new AuctionApiError(
      failure.data.error.status,
      failure.data.error.code,
      failure.data.error.message,
    );
  }

  return result;
}

export function readAuction(
  config: TestRoomConfig,
  token: string,
  signal?: AbortSignal,
): Promise<ReadResult> {
  return request(readResultSchema, endpoint(config), token, { signal });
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

  const result = await request(historyResultSchema, url, token, { signal });

  if (result.ok && result.auction.version > HISTORY_LIMIT) {
    url.searchParams.set("afterSequence", String(result.auction.version - HISTORY_LIMIT));

    return request(historyResultSchema, url, token, { signal });
  }

  return result;
}

export function createAuction(
  config: TestRoomConfig,
  input: CreateAuctionInput = defaultAuctionInput,
): Promise<AuctionActionResult> {
  return request(auctionActionResultSchema, endpoint(config), config.sellerToken, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(createAuctionInputSchema.parse(input)),
  });
}

export function command(
  config: TestRoomConfig,
  action: "start" | "close" | "cancel",
): Promise<AuctionActionResult> {
  return request(auctionActionResultSchema, endpoint(config, `/${action}`), config.sellerToken, {
    method: "POST",
    headers: { "Idempotency-Key": `${action}-${crypto.randomUUID()}` },
  });
}

export function placeBid(
  config: TestRoomConfig,
  amountCents: number,
  idempotencyKey: string,
): Promise<AuctionActionResult> {
  return request(auctionActionResultSchema, endpoint(config, "/bids"), config.bidderToken, {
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
