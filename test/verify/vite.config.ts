// Runs the API locally as production does, except that it trusts the local web app's account
// tokens and made-up participants. State goes to VERIFY_STATE, shared with the web app.
import { join } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import { z } from "zod";

const env = z
  .object({ VERIFY_STATE: z.string().min(1), WEB: z.url(), API: z.url() })
  .parse(process.env);

const text = (value: string) => ({ type: "text" as const, value });

export default defineConfig({
  // Vite allows one dev server per cache folder.
  cacheDir: join(env.VERIFY_STATE, "vite-api"),
  server: { host: "127.0.0.1", port: Number(new URL(env.API).port), strictPort: true },
  plugins: [
    cloudflare({
      persistState: { path: env.VERIFY_STATE },
      // Servers that start together race for the default inspector port.
      inspectorPort: false,
      types: { generate: false },
      config: (loaded) => ({
        ...loaded,
        worker: {
          ...loaded.worker,
          env: {
            ...loaded.worker.env,
            // The web app's database. The skill migrates it by this ID.
            AUTH_DB: { type: "d1" as const, id: "00000000-0000-4000-8000-000000000001" },
            ENVIRONMENT: text("verify"),
            WEB_ORIGINS: text(env.WEB),
            ACCOUNT_TOKEN_ISSUER: text(env.WEB),
            ACCOUNT_TOKEN_AUDIENCE: text(env.API),
            ACCOUNT_TOKEN_JWKS_URL: text(`${env.WEB}/api/auth/jwks`),
            AUCTION_SELLER_SUBS: text("alice"),
            AUCTION_BIDDER_SUBS: text("bob,carol"),
            AUCTION_VIEWER_SUBS: text("victor"),
          },
        },
      }),
    }),
  ],
});
