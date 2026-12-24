import { bindings, defineConfig } from "cf/config";

import * as entrypoint from "./src/server.ts" with { type: "cf-worker" };

// The Vite plugin overrides only secret bindings with local variables, so the dev server declares
// its origins as secrets. Every other mode uses the deployed origin.
function origin(mode: string | undefined, deployed: string) {
  return mode === "development" ? bindings.secret() : bindings.text(deployed);
}

export default defineConfig((ctx) => ({
  worker: {
    name: "gavel-live-web",
    compatibilityDate: "2026-08-22",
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
        headSamplingRate: 0.1,
      },
    },
    // Sign-in goes through the shared auth (https://auth.aranlucas.workers.dev). This Worker keeps
    // its own Better Auth session and signs the account tokens the auction API accepts. The dev
    // server gets the secrets and both origins from .env.schema. An old .dev.vars would replace them.
    env: {
      // Users, sessions and token signing keys. Apply apps/web/migrations before first sign-in.
      DB: bindings.d1({ name: "gavel-live-web-auth" }),
      BETTER_AUTH_URL: origin(ctx.mode, "https://gavel-live-web.aranlucas.workers.dev"),
      // The audience of account tokens: the production auction API.
      AUCTION_API_URL: origin(ctx.mode, "https://cloudflare-live-auction.aranlucas.workers.dev"),
      BETTER_AUTH_SECRET: bindings.secret(),
      BETTER_AUTH_CLIENT_ID: bindings.secret(),
      BETTER_AUTH_CLIENT_SECRET: bindings.secret(),
    },
  },
}));
