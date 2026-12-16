import { bindings, defineConfig, exports } from "cf/config";

import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// People sign in to the Gavel Live web app with the shared auth (https://auth.aranlucas.workers.dev).
// The web app signs short-lived account tokens whose subject is the shared-auth user ID, and this
// API verifies them against the web app's public JWKS.
const WEB_APP_ORIGIN = "https://gavel-live-web.aranlucas.workers.dev";

const PRODUCTION_API_ORIGIN = "https://cloudflare-live-auction.aranlucas.workers.dev";

// Public key for the e2e mode's synthetic account tokens (test/helpers/auth.ts holds the private half).
const E2E_ACCOUNT_JWKS =
  '{"keys":[{"kty":"RSA","n":"r1MQuBi1keNi9nBcwKtW8HOwK-CQtEDATw3bVj2JV42xBISgPvIUjIFQHfgBleW6YlauWEeBpReMxcw-ni0aCX2hGQHkyxCtHXM_hZn31jCBqfKj2-E29AK6ab1BpXqHkbs2uO8E0LdQdFCKVoDFSpCMrs_L7K0INi1ZeZbHzMibLlbQUv9jImAe_sXJ84BNMi66PrfeLe-yKMv5JuKJ5Z6t8Uv1ZzedMuPzyJ3jslezRrRiu8nJIBFs-i-ZDoTMgsqRH1Y0F9em0PJnANchuzh6iYT-IaxAfMtnCFNJHg0fBJmT5NCISlUoStnGqfkP3vJcG02hIkT6Cl1TjrvtlQ","e":"AQAB","kid":"test-key","alg":"RS256"}]}';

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
        DEMO_TOKEN_JWKS: staging ? bindings.secret() : bindings.text(""),
        E2E_SESSIONS: bindings.text(e2e ? "synthetic" : ""),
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
              AUTH_DB: bindings.d1({ name: "gavel-live-web-auth" }),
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
