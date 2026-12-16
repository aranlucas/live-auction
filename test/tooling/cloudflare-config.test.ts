import { fileURLToPath } from "node:url";
import { loadAndParseConfig } from "@cloudflare/config";
import { calculateJwkThumbprint } from "jose";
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
      DEMO_TOKEN_JWKS: textBinding,
    }),
  }),
});

const publicJwksSchema = z.object({
  keys: z.array(
    z.union([
      z.object({ kty: z.literal("EC"), crv: z.string(), x: z.string(), y: z.string() }),
      z.object({ kty: z.literal("RSA"), e: z.string(), n: z.string() }),
    ]),
  ),
});

// Evaluates the same config `cf deploy --mode <mode>` deploys.
async function deployedAuth(mode: "production" | "staging") {
  const { config } = await loadAndParseConfig(configPath, { mode, isPreview: false });
  const { env } = authBindingsSchema.parse(config).worker;
  const jwks = mode === "production" ? env.ACCOUNT_TOKEN_JWKS.value : env.DEMO_TOKEN_JWKS.value;
  // An empty JWKS trusts no key; the Worker answers 503 AUTH_CONFIGURATION_ERROR.
  const keys = jwks === "" ? [] : publicJwksSchema.parse(JSON.parse(jwks)).keys;

  return {
    url: env.ACCOUNT_TOKEN_JWKS_URL.value,
    demoMode: env.DEMO_MODE.value,
    audience:
      mode === "production" ? env.ACCOUNT_TOKEN_AUDIENCE.value : env.DEMO_TOKEN_AUDIENCE.value,
    // RFC 7638 thumbprints, so a reused key cannot hide behind a new kid.
    keys: await Promise.all(keys.map((key) => calculateJwkThumbprint(key))),
  };
}

it("keeps staging's public demo-session signing key out of production's JWKS", async () => {
  const staging = await deployedAuth("staging");
  const production = await deployedAuth("production");

  // Staging signs tokens for anonymous visitors with the private half of a key in its JWKS.
  expect(production.url).toBe("https://gavel-live-web.aranlucas.workers.dev/api/auth/jwks");
  expect(staging.demoMode).toBe("enabled");
  expect(staging.keys).not.toHaveLength(0);
  expect(production.keys.filter((key) => staging.keys.includes(key))).toEqual([]);
});

it("mints staging tokens for an audience that production rejects", async () => {
  const staging = await deployedAuth("staging");
  const production = await deployedAuth("production");

  expect(staging.audience).not.toBe(production.audience);
});
