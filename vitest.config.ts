import { privateJwk } from "./test/helpers/auth";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    setupFiles: ["test/helpers/sessions.ts"],
    include: ["test/**/*.test.ts"],
    exclude: ["test/production/**", "test/tooling/**"],
  },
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
            '{"keys":[{"kty":"RSA","n":"r1MQuBi1keNi9nBcwKtW8HOwK-CQtEDATw3bVj2JV42xBISgPvIUjIFQHfgBleW6YlauWEeBpReMxcw-ni0aCX2hGQHkyxCtHXM_hZn31jCBqfKj2-E29AK6ab1BpXqHkbs2uO8E0LdQdFCKVoDFSpCMrs_L7K0INi1ZeZbHzMibLlbQUv9jImAe_sXJ84BNMi66PrfeLe-yKMv5JuKJ5Z6t8Uv1ZzedMuPzyJ3jslezRrRiu8nJIBFs-i-ZDoTMgsqRH1Y0F9em0PJnANchuzh6iYT-IaxAfMtnCFNJHg0fBJmT5NCISlUoStnGqfkP3vJcG02hIkT6Cl1TjrvtlQ","e":"AQAB","kid":"test-key","alg":"RS256"}]}',
          ACCOUNT_TOKEN_ISSUER: "https://auction.test",
          ACCOUNT_TOKEN_AUDIENCE: "live-auction-test",
          ACCOUNT_TOKEN_JWKS_URL: "",
          ACCOUNT_TOKEN_JWKS:
            '{"keys":[{"kty":"RSA","n":"r1MQuBi1keNi9nBcwKtW8HOwK-CQtEDATw3bVj2JV42xBISgPvIUjIFQHfgBleW6YlauWEeBpReMxcw-ni0aCX2hGQHkyxCtHXM_hZn31jCBqfKj2-E29AK6ab1BpXqHkbs2uO8E0LdQdFCKVoDFSpCMrs_L7K0INi1ZeZbHzMibLlbQUv9jImAe_sXJ84BNMi66PrfeLe-yKMv5JuKJ5Z6t8Uv1ZzedMuPzyJ3jslezRrRiu8nJIBFs-i-ZDoTMgsqRH1Y0F9em0PJnANchuzh6iYT-IaxAfMtnCFNJHg0fBJmT5NCISlUoStnGqfkP3vJcG02hIkT6Cl1TjrvtlQ","e":"AQAB","kid":"test-key","alg":"RS256"}]}',
          DEMO_AUTH_PRIVATE_JWK: JSON.stringify(privateJwk),
        },
      },
    }),
  ],
});
