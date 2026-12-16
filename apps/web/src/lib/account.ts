import { decodeJwt } from "jose";
import { z } from "zod";
import type { TestRoomConfig } from "./room-config";

/** Provider ID for the shared auth. Better Auth 1.7 calls back to /api/auth/callback/sidequest. */
export const AUTH_PROVIDER = "sidequest";

const accountTokenResponseSchema = z.object({ token: z.string().min(1) });

const accountTokenClaimsSchema = z.object({
  sub: z.string().min(1),
  aud: z.string().url(),
});

export interface AccountToken {
  token: string;
  /** The shared-auth user ID the auction API checks against its participant lists. */
  accountId: string;
  /** Origin of the only auction API this token is for. */
  apiOrigin: string;
}

/** Fetches a 15-minute account token for the signed-in session from this app's Better Auth. */
export async function fetchAccountToken(signal?: AbortSignal): Promise<AccountToken> {
  const response = await fetch("/api/auth/token", {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    signal,
  });

  if (!response.ok) {
    throw new Error(`Your account token is unavailable (HTTP ${response.status}). Sign in again.`);
  }

  const { token } = accountTokenResponseSchema.parse(await response.json());
  const claims = accountTokenClaimsSchema.parse(decodeJwt(token));

  return { token, accountId: claims.sub, apiOrigin: new URL(claims.aud).origin };
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Lets the signed-in account act in a room only when the room has no pasted credentials and
 * targets the API the token was issued for, so the token is never sent to another endpoint.
 */
export function withAccountCredentials(
  config: TestRoomConfig,
  account?: AccountToken,
): TestRoomConfig {
  if (
    !account ||
    config.sellerToken ||
    config.bidderToken ||
    config.viewerToken ||
    originOf(config.apiBaseUrl) !== account.apiOrigin
  ) {
    return config;
  }

  return {
    ...config,
    sellerToken: account.token,
    bidderToken: account.token,
    viewerToken: account.token,
  };
}

/** A fresh lot on the account's API with no stored credentials; the account token fills them. */
export function hostedLotConfig(account: AccountToken): TestRoomConfig {
  return {
    apiBaseUrl: account.apiOrigin,
    auctionId: `lot-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
    sellerToken: "",
    bidderToken: "",
    viewerToken: "",
  };
}
