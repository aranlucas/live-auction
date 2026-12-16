import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: { include: ["test/**/*.test.ts"], exclude: ["test/production/**", "test/tooling/**"] },
  plugins: [
    cloudflareTest({
      config: "./cloudflare.config.ts",
      miniflare: {
        // Test-only: listDurableObjectIds() can only list namespaces bound in env.
        durableObjects: { AUCTIONS: "Auction" },
        bindings: {
          ENVIRONMENT: "test",
          DEMO_MODE: "enabled",
          AUCTION_SELLER_SUBS: "seller-1,seller-integration",
          AUCTION_VIEWER_SUBS: "test-viewer,integration-viewer,socket-viewer,resume-viewer",
          AUCTION_BIDDER_SUBS: [
            "seller-1",
            "retry-bidder",
            "winner",
            "late",
            "bidder-limit",
            "bidder-a",
            "bidder-b",
            "socket-bidder",
            "resume-bidder",
            "resume-bidder-2",
            "late-bidder",
            ...Array.from({ length: 100 }, (_, i) => `bidder-${i},burst-bidder-${i}`),
          ].join(","),
          DEMO_TOKEN_ISSUER: "https://demo.test",
          DEMO_TOKEN_AUDIENCE: "demo",
          DEMO_TOKEN_JWKS:
            '{"keys":[{"kty":"EC","x":"IYqpUjFfCd9FMDnpzRlIx0tTSRpbI7m7-q-hdmbpOc8","y":"uP6hmtNlUIjz8wCDxZe0-T4gDJn7Oh7cZa_kYgKMlYU","crv":"P-256","kid":"test-key","alg":"ES256"}]}',
          ACCOUNT_TOKEN_ISSUER: "https://auction.test",
          ACCOUNT_TOKEN_AUDIENCE: "live-auction-test",
          ACCOUNT_TOKEN_JWKS_URL: "",
          ACCOUNT_TOKEN_JWKS:
            '{"keys":[{"kty":"EC","x":"IYqpUjFfCd9FMDnpzRlIx0tTSRpbI7m7-q-hdmbpOc8","y":"uP6hmtNlUIjz8wCDxZe0-T4gDJn7Oh7cZa_kYgKMlYU","crv":"P-256","kid":"test-key","alg":"ES256"}]}',
          DEMO_AUTH_PRIVATE_JWK:
            '{"kty":"EC","x":"IYqpUjFfCd9FMDnpzRlIx0tTSRpbI7m7-q-hdmbpOc8","y":"uP6hmtNlUIjz8wCDxZe0-T4gDJn7Oh7cZa_kYgKMlYU","crv":"P-256","d":"n-2hnjyEEPICbvTma4YoJeSnht8wo5zdkXFtTIv8-nQ","kid":"test-key","alg":"ES256"}',
        },
      },
    }),
  ],
});
