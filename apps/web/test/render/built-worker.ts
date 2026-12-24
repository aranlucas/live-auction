import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { Miniflare, Response as RuntimeResponse, type Request as RuntimeRequest } from "miniflare";
import { z } from "zod";

const origin = "https://web.example.test";

const issuer = "https://auth.aranlucas.workers.dev/api/auth";

export const userInfoUrl = `${issuer}/oauth2/userinfo`;

export const redirectTarget = "https://auth.aranlucas.workers.dev/moved";

const webRoot = fileURLToPath(new URL("../../", import.meta.url));

const builtConfigSchema = z.object({
  name: z.string(),
  compatibilityDate: z.string(),
  compatibilityFlags: z.array(z.string()),
});

const profile = { sub: "shared-id", name: "Test" };

/**
 * Runs the built Worker in workerd with its own compatibility date and flags. Shared auth is
 * replaced at the network, so the runtime's own fetch and redirect handling stay in place.
 */
export async function startBuiltWorker() {
  const directory = join(webRoot, ".cloudflare/output/v1/workers/default");
  const bundle = join(directory, "bundle");
  const keys = await generateKeyPair("RS256");
  const jwk = await exportJWK(keys.publicKey);
  const requests: string[] = [];
  const cookies = new Map<string, string>();
  let nonce = "";
  let userInfoRedirects = false;

  async function sharedAuth(request: RuntimeRequest) {
    requests.push(request.url);

    switch (request.url) {
      case `${issuer}/.well-known/openid-configuration`:
        return RuntimeResponse.json({
          issuer,
          authorization_endpoint: `${issuer}/oauth2/authorize`,
          token_endpoint: `${issuer}/oauth2/token`,
          userinfo_endpoint: userInfoUrl,
          jwks_uri: `${issuer}/jwks`,
          id_token_signing_alg_values_supported: ["RS256"],
        });
      case `${issuer}/jwks`:
        return RuntimeResponse.json({ keys: [{ ...jwk, alg: "RS256", kid: "test" }] });

      case `${issuer}/oauth2/token`:
        return RuntimeResponse.json({
          access_token: "upstream",
          token_type: "Bearer",
          expires_in: 300,
          scope: "openid profile email",
          id_token: await new SignJWT({ nonce })
            .setProtectedHeader({ alg: "RS256", kid: "test" })
            .setSubject(profile.sub)
            .setIssuer(issuer)
            .setAudience("client")
            .setIssuedAt()
            .setExpirationTime("5m")
            .sign(keys.privateKey),
        });

      case userInfoUrl:
        return userInfoRedirects
          ? new RuntimeResponse(null, { status: 302, headers: { Location: redirectTarget } })
          : RuntimeResponse.json(profile);
      // Following the redirect would find a valid profile and sign the user in.
      case redirectTarget:
        return RuntimeResponse.json(profile);
      default:
        return new RuntimeResponse(null, { status: 404 });
    }
  }

  const modules = Object.fromEntries(
    readdirSync(bundle, { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".js"))
      .map((path) => [
        path,
        { type: "esm" as const, contents: readFileSync(join(bundle, path), "utf8") },
      ]),
  );

  const builtConfig = builtConfigSchema.parse(
    JSON.parse(readFileSync(join(directory, "worker.config.json"), "utf8")),
  );

  const runtime = new Miniflare({
    workers: [
      {
        config: {
          ...builtConfig,
          manifest: { mainModule: "index.js", modules },
          env: {
            DB: { type: "d1", id: "test" },
            BETTER_AUTH_URL: { type: "text", value: origin },
            BETTER_AUTH_SECRET: { type: "text", value: crypto.randomUUID() },
            BETTER_AUTH_CLIENT_ID: { type: "text", value: "client" },
            BETTER_AUTH_CLIENT_SECRET: { type: "text", value: "secret" },
            AUCTION_API_URL: { type: "text", value: "https://api.example.test" },
          },
        },
        dev: { outboundService: { type: "fetcher", handler: sharedAuth } },
      },
    ],
  });

  const db = await runtime.getD1Database("DB");

  const statements = readFileSync(join(webRoot, "migrations/0001_better_auth.sql"), "utf8")
    .replaceAll(/^--.*$/gm, "")
    .split(";")
    .filter((sql) => sql.trim());

  await db.batch(statements.map((sql) => db.prepare(sql)));

  /** Calls /api/auth like one browser would, keeping its cookies. */
  async function call(path: string, body?: Record<string, string>) {
    const response = await runtime.dispatchFetch(`${origin}/api/auth/${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        origin,
        "content-type": "application/json",
        cookie: [...cookies.values()].join("; "),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "manual",
    });

    for (const cookie of response.headers.getSetCookie()) {
      cookies.set(cookie.split("=")[0], cookie.split(";")[0]);
    }

    return response;
  }

  return {
    call,
    requests,
    dispose: () => runtime.dispose(),
    redirectUserInfo: () => {
      userInfoRedirects = true;
    },
    /** Completes the redirect flow and returns the callback's response. */
    signIn: async () => {
      const start = await call("sign-in/social", {
        provider: "sidequest",
        callbackURL: `${origin}/`,
      });

      const { url } = z.object({ url: z.url() }).parse(await start.json());
      const authorize = new URL(url).searchParams;
      nonce = authorize.get("nonce") ?? "";

      return call(
        `callback/sidequest?${new URLSearchParams({
          code: "code",
          state: authorize.get("state") ?? "",
        }).toString()}`,
      );
    },
  };
}
