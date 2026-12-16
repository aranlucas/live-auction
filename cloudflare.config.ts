import { bindings, defineConfig, exports } from "cf/config";

import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// People sign in to the Gavel Live web app with the shared auth (https://auth.aranlucas.workers.dev).
// The web app signs short-lived account tokens whose subject is the shared-auth user ID, and this
// API verifies them against the web app's public JWKS.
const WEB_APP_ORIGIN = "https://gavel-live-web.aranlucas.workers.dev";

const PRODUCTION_API_ORIGIN = "https://cloudflare-live-auction.aranlucas.workers.dev";

// Public key for the e2e mode's synthetic account tokens (test/helpers/auth.ts holds the private half).
const E2E_ACCOUNT_JWKS =
  '{"keys":[{"kty":"EC","x":"IYqpUjFfCd9FMDnpzRlIx0tTSRpbI7m7-q-hdmbpOc8","y":"uP6hmtNlUIjz8wCDxZe0-T4gDJn7Oh7cZa_kYgKMlYU","crv":"P-256","kid":"test-key","alg":"ES256"}]}';

// Staging's DEMO_AUTH_PRIVATE_JWK Worker secret signs public demo sessions with this key. Only
// staging trusts it, so a token minted for an anonymous visitor cannot authenticate in production.
const STAGING_DEMO_JWKS =
  '{"keys":[{"kty":"EC","x":"YPrGDt7Vu1jwOGcQFdVDfbgQjiBe_Ds_8d_nKhVGeX8","y":"TpHR0QvFesA5VUnYeLLk2r_sPCJwMoVg3VPxR4I1gb4","crv":"P-256","alg":"ES256","use":"sig","kid":"6332bef5-8e80-4ef0-8022-8ed9ebd78377"}]}';

export default defineConfig((ctx) => {
  const staging = ctx.mode === "staging";
  const e2e = ctx.mode === "e2e";
  const production = !staging && !e2e;

  return {
    worker: {
      exports: {
        Auction: exports.durableObject({ storage: "sqlite" }),
        AuctionFanout: exports.durableObject({ storage: "sqlite" }),
      },
      name: e2e
        ? "cloudflare-live-auction-e2e"
        : staging
          ? "cloudflare-live-auction-staging"
          : "cloudflare-live-auction",
      compatibilityDate: "2026-08-22",
      // global_fetch_strictly_public lets this Worker fetch the web app's workers.dev JWKS.
      compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
      entrypoint,
      observability: {
        enabled: true,
        logs: {
          enabled: true,
          headSamplingRate: 1,
        },
        traces: {
          enabled: true,
          headSamplingRate: staging ? 1 : 0.1,
        },
      },
      env: {
        ENVIRONMENT: bindings.text(e2e ? "test" : staging ? "staging" : "production"),
        DEMO_MODE: bindings.text(staging ? "enabled" : "disabled"),
        // Staging's anonymous demo is the only place demo tokens are minted or trusted.
        DEMO_TOKEN_ISSUER: bindings.text(staging ? "https://cloudflare-live-auction.example" : ""),
        DEMO_TOKEN_AUDIENCE: bindings.text(staging ? "cloudflare-live-auction-staging" : ""),
        DEMO_TOKEN_JWKS: bindings.text(staging ? STAGING_DEMO_JWKS : ""),
        // Account tokens. Staging trusts none; production trusts only the web app's JWKS.
        ACCOUNT_TOKEN_ISSUER: bindings.text(
          e2e ? "https://auction.test" : staging ? "" : WEB_APP_ORIGIN,
        ),
        ACCOUNT_TOKEN_AUDIENCE: bindings.text(
          e2e ? "live-auction-test" : staging ? "" : PRODUCTION_API_ORIGIN,
        ),
        ACCOUNT_TOKEN_JWKS_URL: bindings.text(production ? `${WEB_APP_ORIGIN}/api/auth/jwks` : ""),
        ACCOUNT_TOKEN_JWKS: bindings.text(e2e ? E2E_ACCOUNT_JWKS : ""),
        // Comma-separated shared-auth user IDs (the `sub` claim) and what each may do. Everyone
        // listed can watch; production sets these as Worker secrets.
        ...(production
          ? {
              AUCTION_SELLER_SUBS: bindings.secret(),
              AUCTION_BIDDER_SUBS: bindings.secret(),
              AUCTION_VIEWER_SUBS: bindings.secret(),
            }
          : {
              AUCTION_SELLER_SUBS: bindings.text(e2e ? "e2e-seller,integration-seller" : ""),
              AUCTION_BIDDER_SUBS: bindings.text(
                e2e
                  ? [
                      "e2e-bidder",
                      "integration-low-bidder",
                      "integration-next-bidder",
                      "wrong-role",
                      "cancel-late",
                      "alarm-winner",
                      ...Array.from({ length: 24 }, (_, i) => `integration-bidder-${i}`),
                    ].join(",")
                  : "",
              ),
              AUCTION_VIEWER_SUBS: bindings.text(e2e ? "e2e-viewer,integration-viewer" : ""),
            }),
        WEB_ORIGINS: bindings.text(
          e2e
            ? "http://127.0.0.1:3000"
            : "https://live-auction.localhost,https://gavel-live-web.aranlucas.workers.dev",
        ),
        READ_RATE_LIMITER: bindings.rateLimit({
          namespace: staging ? "1101" : "1201",
          simple: {
            limit: staging ? 600 : 240,
            period: 60,
          },
        }),
        COMMAND_RATE_LIMITER: bindings.rateLimit({
          namespace: staging ? "1102" : "1202",
          simple: {
            limit: staging ? 600 : 120,
            period: 60,
          },
        }),
      },
    },
  };
});
