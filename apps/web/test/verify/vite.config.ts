// Runs the web app locally with throwaway storage. worker.ts stands in for shared auth.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { z } from "zod";

const env = z
  .object({ VERIFY_STATE: z.string().min(1), WEB: z.url(), API: z.url() })
  .parse(process.env);

const text = (value: string) => ({ type: "text" as const, value });

export default defineConfig({
  root: fileURLToPath(new URL("../../", import.meta.url)),
  // Vite allows one dev server per cache folder.
  cacheDir: join(env.VERIFY_STATE, "vite-web"),
  resolve: { tsconfigPaths: true },
  server: { host: "127.0.0.1", port: Number(new URL(env.WEB).port), strictPort: true },
  plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      persistState: { path: env.VERIFY_STATE },
      // Servers that start together race for the default inspector port.
      inspectorPort: false,
      types: { generate: false },
      config: (loaded) => ({
        ...loaded,
        worker: {
          ...loaded.worker,
          entrypoint: fileURLToPath(new URL("worker.ts", import.meta.url)),
          env: {
            ...loaded.worker.env,
            DB: { type: "d1" as const, id: "00000000-0000-4000-8000-000000000001" },
            BETTER_AUTH_URL: text(env.WEB),
            AUCTION_API_URL: text(env.API),
            BETTER_AUTH_CLIENT_ID: text("verify"),
            BETTER_AUTH_CLIENT_SECRET: text("verify-only-client-secret"),
            BETTER_AUTH_SECRET: text("verify-only-session-secret-32-characters"),
          },
        },
      }),
    }),
    tanstackStart(),
    viteReact(),
  ],
});
