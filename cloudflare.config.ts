import { bindings, defineConfig, exports } from "cf/config";

import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Public verification keys only. Each deployed mode trusts its own keys and audience, so a token
// minted by staging's anonymous demo-session route cannot authenticate against production.
const E2E_JWKS =
  '{"keys":[{"kty":"EC","x":"IYqpUjFfCd9FMDnpzRlIx0tTSRpbI7m7-q-hdmbpOc8","y":"uP6hmtNlUIjz8wCDxZe0-T4gDJn7Oh7cZa_kYgKMlYU","crv":"P-256","kid":"test-key","alg":"ES256"}]}';

// Staging's DEMO_AUTH_PRIVATE_JWK Worker secret signs public demo sessions with this key.
const STAGING_DEMO_JWKS =
  '{"keys":[{"kty":"EC","x":"YPrGDt7Vu1jwOGcQFdVDfbgQjiBe_Ds_8d_nKhVGeX8","y":"TpHR0QvFesA5VUnYeLLk2r_sPCJwMoVg3VPxR4I1gb4","crv":"P-256","alg":"ES256","use":"sig","kid":"6332bef5-8e80-4ef0-8022-8ed9ebd78377"}]}';

// Add the production issuer's public JWKS here; never the staging demo key. While it is empty,
// production authenticated routes fail closed with 503 AUTH_CONFIGURATION_ERROR.
const PRODUCTION_JWKS = "";

export default defineConfig((ctx) => {
  const staging = ctx.mode === "staging";
  const e2e = ctx.mode === "e2e";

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
      compatibilityFlags: ["nodejs_compat"],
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
        AUTH_ISSUER: bindings.text(
          e2e ? "https://auction.test" : "https://cloudflare-live-auction.example",
        ),
        AUTH_AUDIENCE: bindings.text(
          e2e
            ? "live-auction-test"
            : staging
              ? "cloudflare-live-auction-staging"
              : "cloudflare-live-auction",
        ),
        AUTH_JWKS_URL: bindings.text(""),
        WEB_ORIGINS: bindings.text(
          e2e
            ? "http://127.0.0.1:3000"
            : "https://live-auction.localhost,https://gavel-live-web.aranlucas.workers.dev",
        ),
        AUTH_JWKS_JSON: bindings.text(
          e2e ? E2E_JWKS : staging ? STAGING_DEMO_JWKS : PRODUCTION_JWKS,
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
