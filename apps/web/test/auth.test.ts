// @vitest-environment node
import { ACTIVE_SESSION_SQL } from "../../../src/auth";
import { z } from "zod";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { SignJWT, generateKeyPair, exportJWK, jwtVerify, createLocalJWKSet } from "jose";
import { it, expect, vi, afterEach } from "vitest";
import { authResponse, readAuthConfig } from "#/server/auth";

const issuer = "https://auth.aranlucas.workers.dev/api/auth";
const origin = "https://web.example.test";

afterEach(() => {
  vi.unstubAllGlobals();
});

// Only a verified ID token from our issuer may establish the session used to sign API requests.
it.each([
  "valid",
  "no-email",
  "mismatch",
  "issuer",
  "RS384",
  "ES256",
  "audience",
  "expiry",
  "signature",
  "nonce",
  "missing",
  "scope",
])("OIDC callback: %s", async (scenario) => {
  const allowed = ["valid", "no-email"].includes(scenario);

  const DB = new DatabaseSync(":memory:");
  DB.exec(readFileSync(new URL("../migrations/0001_better_auth.sql", import.meta.url), "utf8"));

  const env = {
    DB,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: crypto.randomUUID(),
    BETTER_AUTH_CLIENT_ID: "client",
    BETTER_AUTH_CLIENT_SECRET: "secret",
    AUCTION_API_URL: "https://api.example.test",
  };

  const alg = ["RS384", "ES256"].includes(scenario) ? scenario : "RS256";
  const iss = scenario === "issuer" ? "https://other.example.test" : issuer;
  const keys = await generateKeyPair(alg);
  const jwks = { keys: [{ ...(await exportJWK(keys.publicKey)), alg, kid: "test" }] };
  let token = "";
  let profileCalls = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);

    const url = input instanceof Request ? input.url : String(input);

    if (url === issuer + "/.well-known/openid-configuration") {
      return Response.json({
        userinfo_endpoint: issuer + "/oauth2/userinfo",
        issuer: iss,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/jwks",
        id_token_signing_alg_values_supported: [alg],
      });
    }

    if (url === issuer + "/oauth2/userinfo") {
      profileCalls++;

      if (request.headers.get("Authorization") !== "Bearer test") {
        return new Response(null, { status: 401 });
      }

      return Response.json({
        sub: scenario === "mismatch" ? "other" : "shared-id",
        name: "Test",
        email: scenario === "no-email" ? undefined : "one@example.test",
        email_verified: true,
      });
    }

    if (url === issuer + "/jwks") {
      return Response.json(jwks);
    }

    if (url === issuer + "/token") {
      const body = new URLSearchParams(await request.text());

      if (
        request.headers.get("Authorization") !== "Basic " + btoa("client:secret") ||
        body.has("client_secret")
      ) {
        return Response.json({ error: "invalid_client" }, { status: 401 });
      }

      return Response.json({
        access_token: "test",
        scope: scenario === "scope" ? "openid profile" : "openid profile email",
        token_type: "Bearer",
        expires_in: 300,
        id_token: scenario === "missing" ? undefined : token,
      });
    }

    throw new Error("Unexpected fetch");
  });
  const cookies = new Map<string, string>();

  async function call(path: string, body?: Record<string, string>) {
    const response = await authResponse(
      new Request(origin + "/api/auth/" + path, {
        method: body ? "POST" : "GET",
        headers: {
          origin,
          "content-type": "application/json",
          cookie: [...cookies.values()].join("; "),
        },
        body: JSON.stringify(body),
      }),
      env,
    );

    for (const cookie of response.headers.getSetCookie()) {
      cookies.set(cookie.split("=")[0], cookie.split(";")[0]);
    }

    return response;
  }

  expect((await call("token")).status).toBe(401);
  const login = await call("sign-in/social", { provider: "sidequest", callbackURL: origin + "/" });
  const params = new URL(z.object({ url: z.url() }).parse(await login.json()).url).searchParams;
  expect(params.get("redirect_uri")).toBe(origin + "/api/auth/callback/sidequest");
  expect(params.get("scope")?.split(" ")).toEqual(
    expect.arrayContaining(["openid", "profile", "email"]),
  );
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(params.get("nonce")).toBeTruthy();
  token = await new SignJWT({
    nonce: scenario === "nonce" ? "bad" : params.get("nonce"),
  })
    .setProtectedHeader({ alg, kid: "test" })
    .setSubject("shared-id")
    .setIssuer(iss)
    .setAudience(scenario === "audience" ? "bad" : "client")
    .setIssuedAt()
    .setExpirationTime(scenario === "expiry" ? 1 : "5m")
    .sign(scenario === "signature" ? (await generateKeyPair(alg)).privateKey : keys.privateKey);
  await call(
    "callback/sidequest?" +
      new URLSearchParams({ state: params.get("state") ?? "", code: "code" }).toString(),
  );
  expect(profileCalls).toBe(allowed || scenario === "mismatch" ? 1 : 0);
  const response = await call("token");
  expect(response.status).toBe(allowed ? 200 : 401);

  if (!allowed) {
    DB.close();

    return;
  }

  {
    const result = await jwtVerify(
      z.object({ token: z.string() }).parse(await response.json()).token,
      createLocalJWKSet(await (await call("jwks")).json()),
      { issuer: origin, audience: env.AUCTION_API_URL },
    );

    expect(result.protectedHeader.alg).toBe("RS256");
    expect(result.payload.sid).toBeTruthy();
    expect(result.payload.sub).toBe("shared-id");
    expect(DB.prepare("SELECT email FROM user").get()?.email).toBe(
      scenario === "no-email" ? "shared-id@users.sidequest.invalid" : "one@example.test",
    );

    const active = () =>
      DB.prepare(ACTIVE_SESSION_SQL).all(
        JSON.stringify([[result.payload.sid, result.payload.sub]]),
        Date.now(),
      );

    expect(active()).toHaveLength(1);
    await call("sign-out", {});
    expect(active()).toHaveLength(0);
    expect((await call("token")).status).toBe(401);
  }

  DB.close();
});

it("fails closed before contacting discovery if Worker secrets are absent", async () => {
  const response = await authResponse(new Request(origin + "/api/auth/token"), {
    DB: new DatabaseSync(":memory:"),
  });

  expect(response.status).toBe(503);
  expect(await response.text()).toContain("BETTER_AUTH_SECRET");
});

// Portless serves local apps at *.localhost. Any other plain HTTP origin could expose sessions.
const configWithOrigin = (url: string) => () =>
  readAuthConfig({
    BETTER_AUTH_URL: url,
    BETTER_AUTH_SECRET: crypto.randomUUID(),
    BETTER_AUTH_CLIENT_ID: "client",
    BETTER_AUTH_CLIENT_SECRET: "secret",
    AUCTION_API_URL: "https://api.example.test",
  });

it("allows plain HTTP on a *.localhost origin", () => {
  const url = "http://web.live-auction.localhost:4000";

  expect(configWithOrigin(url)().baseURL).toBe(url);
});

it.each(["http://web.example.test", "http://localhost.example.test", "http://notlocalhost"])(
  "refuses plain HTTP on %s",
  (url) => {
    expect(configWithOrigin(url)).toThrow("BETTER_AUTH_URL must use HTTPS");
  },
);
