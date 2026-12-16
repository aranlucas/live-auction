import { fileURLToPath } from "node:url";
import { loadAndParseConfig } from "@cloudflare/config";

import { expect, it } from "vitest";
import { z } from "zod";

const configPath = fileURLToPath(new URL("../../cloudflare.config.ts", import.meta.url));

const textBinding = z.object({ type: z.literal("text"), value: z.string() });

const authBindingsSchema = z.object({
  worker: z.object({
    env: z.object({
      DEMO_MODE: textBinding,
      ACCOUNT_TOKEN_AUDIENCE: textBinding,
      ACCOUNT_TOKEN_JWKS: textBinding,
      ACCOUNT_TOKEN_JWKS_URL: textBinding,
      DEMO_TOKEN_AUDIENCE: textBinding,
      DEMO_TOKEN_JWKS: z.union([textBinding, z.object({ type: z.literal("secret") })]),
    }),
  }),
});

// Evaluates the same config `cf deploy --mode <mode>` deploys.
async function deployedAuth(mode: "production" | "staging") {
  const { config } = await loadAndParseConfig(configPath, { mode, isPreview: false });
  const { env } = authBindingsSchema.parse(config).worker;

  return {
    url: env.ACCOUNT_TOKEN_JWKS_URL.value,
    demoMode: env.DEMO_MODE.value,
    audience:
      mode === "production" ? env.ACCOUNT_TOKEN_AUDIENCE.value : env.DEMO_TOKEN_AUDIENCE.value,
    demoKey: env.DEMO_TOKEN_JWKS,
    inlineKeys: env.ACCOUNT_TOKEN_JWKS.value,
  };
}

it("keeps staging's public demo-session signing key out of production's JWKS", async () => {
  const staging = await deployedAuth("staging");
  const production = await deployedAuth("production");

  // Staging signs tokens for anonymous visitors with the private half of a key in its JWKS.
  expect(production.url).toBe("https://gavel-live-web.aranlucas.workers.dev/api/auth/jwks");
  expect(staging.demoMode).toBe("enabled");
  expect(staging.demoKey.type).toBe("secret");
  expect(production.demoMode).toBe("disabled");
  expect(production.demoKey).toEqual({ type: "text", value: "" });
  expect(production.inlineKeys).toBe("");
});

it("mints staging tokens for an audience that production rejects", async () => {
  const staging = await deployedAuth("staging");
  const production = await deployedAuth("production");

  expect(staging.audience).not.toBe(production.audience);
});
