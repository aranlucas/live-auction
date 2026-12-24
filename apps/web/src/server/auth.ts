import { z } from "zod";
import { decodeJwt, decodeProtectedHeader } from "jose";
import type { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { jwt } from "better-auth/plugins/jwt";
import { AUTH_PROVIDER } from "#/lib/account";

export { AUTH_PROVIDER };

export const DEFAULT_AUTH_SERVER_URL = "https://auth.aranlucas.workers.dev";

export interface AuthEnvironment {
  /** The app's own D1 database, which holds users, sessions and signing keys. */
  readonly DB: D1Database | DatabaseSync;
  /** This app's browser-facing origin, for example https://gavel-live-web.aranlucas.workers.dev. */
  readonly BETTER_AUTH_URL?: string;
  readonly BETTER_AUTH_SECRET?: string;
  /** The confidential web client created for this app on the shared auth's operator page. */
  readonly BETTER_AUTH_CLIENT_ID?: string;
  readonly BETTER_AUTH_CLIENT_SECRET?: string;
  /** The auction API origin, which is the audience of the account tokens this app signs. */
  readonly AUCTION_API_URL?: string;
}

export interface AuthConfig {
  baseURL: string;
  secret: string;
  clientId: string;
  clientSecret: string;
  apiURL: string;
}

export class AuthConfigurationError extends Error {}

const REQUIRED = [
  "BETTER_AUTH_URL",
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_CLIENT_ID",
  "BETTER_AUTH_CLIENT_SECRET",
  "AUCTION_API_URL",
] as const;

/** Reads sign-in settings and refuses to start without every one of them. */
export function readAuthConfig(env: Omit<AuthEnvironment, "DB">): AuthConfig {
  const missing = REQUIRED.filter((name) => !env[name]?.trim());

  if (missing.length > 0) {
    throw new AuthConfigurationError(`Sign-in is not configured: set ${missing.join(", ")}`);
  }

  const secret = env.BETTER_AUTH_SECRET?.trim() ?? "";

  if (secret.length < 32) {
    throw new AuthConfigurationError("BETTER_AUTH_SECRET must be at least 32 characters");
  }

  return {
    baseURL: origin("BETTER_AUTH_URL", env.BETTER_AUTH_URL),
    secret,
    clientId: env.BETTER_AUTH_CLIENT_ID?.trim() ?? "",
    clientSecret: env.BETTER_AUTH_CLIENT_SECRET?.trim() ?? "",
    apiURL: origin("AUCTION_API_URL", env.AUCTION_API_URL),
  };
}

function origin(name: string, value = ""): string {
  let url: URL;

  try {
    url = new URL(value.trim());
  } catch {
    throw new AuthConfigurationError(`${name} must be an absolute URL`);
  }

  const loopback =
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.hostname.endsWith(".localhost");

  if (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) {
    throw new AuthConfigurationError(`${name} must use HTTPS`);
  }

  return url.origin;
}

export function discoveryUrl(serverURL: string): string {
  return `${serverURL}/api/auth/.well-known/openid-configuration`;
}

interface AccountLink {
  providerId: string;
  accountId: string;
}

/** The shared-auth `sub` behind a local user. Account tokens carry it, never the local user ID. */
export async function sharedAuthSubject(
  accounts: readonly AccountLink[] | Promise<readonly AccountLink[]>,
): Promise<string> {
  const subjects = (await accounts)
    .filter((account) => account.providerId === AUTH_PROVIDER)
    .map((account) => account.accountId);

  if (subjects.length !== 1 || !subjects[0]) {
    throw new APIError("FORBIDDEN", {
      message: "This session is not linked to exactly one shared-auth account",
    });
  }

  return subjects[0];
}

const requiredScopes = ["openid", "profile", "email"];

const identity = z.object({
  iss: z.literal(DEFAULT_AUTH_SERVER_URL + "/api/auth"),
  sub: z.string().min(1).max(200),
});

const userInfo = z.object({
  sub: z.string().min(1),
  picture: z.url().nullish(),
  email: z.email().nullish(),
  email_verified: z.boolean().optional(),
  name: z.string().nullish(),
});

export function createAuth(config: AuthConfig, database: AuthEnvironment["DB"]) {
  const auth = betterAuth({
    appName: "Gavel Live",
    baseURL: config.baseURL,
    secret: config.secret,
    database,
    telemetry: { enabled: false },
    emailAndPassword: { enabled: false },
    account: {
      encryptOAuthTokens: true,
      // One local user is exactly one shared-auth account.
      accountLinking: { enabled: false },
    },
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    rateLimit: { enabled: true, storage: "database" },
    advanced: { database: { generateId: "uuid" } },
    hooks: {
      before: createAuthMiddleware((context) => {
        // Only the redirect flow, with PKCE, state and nonce, may create a session. A posted
        // ID token would let anyone holding one replay it here.
        if (
          context.path === "/sign-in/social" &&
          z.object({ idToken: z.unknown().nonoptional() }).safeParse(context.body).success
        ) {
          throw new APIError("BAD_REQUEST", { message: "Sign in through the shared auth" });
        }

        return Promise.resolve();
      }),
    },
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: AUTH_PROVIDER,
            clientId: config.clientId,
            clientSecret: config.clientSecret,
            // Clients made with Create client on the operator page default to client_secret_basic.
            authentication: "basic",
            discoveryUrl: discoveryUrl(DEFAULT_AUTH_SERVER_URL),
            // Better Auth verifies the signature, audience and nonce against discovery first.
            // Independently constrain the verified identity to our issuer and signing algorithm.
            getUserInfo: async ({ accessToken, idToken, scopes }) => {
              if (
                !idToken ||
                !accessToken ||
                !requiredScopes.every((scope) => scopes?.includes(scope)) ||
                decodeProtectedHeader(idToken).alg !== "RS256"
              ) {
                return null;
              }

              const claims = identity.safeParse(decodeJwt(idToken));

              if (!claims.success) {
                return null;
              }

              const { sub } = claims.data;

              const response = await fetch(DEFAULT_AUTH_SERVER_URL + "/api/auth/oauth2/userinfo", {
                headers: { Authorization: "Bearer " + accessToken },
                // Never send the access token on to a redirect. Workers rejects
                // redirect: "error", so a 3xx comes back here and fails the ok check.
                redirect: "manual",
                signal: AbortSignal.timeout(10000),
              });

              if (!response.ok) {
                return null;
              }

              const profile = userInfo.safeParse(await response.json());

              if (!profile.success || profile.data.sub !== sub) {
                return null;
              }

              const { email, email_verified, name, picture } = profile.data;

              return {
                id: sub,
                sub,
                email: email ?? sub + "@users.sidequest.invalid",
                emailVerified: Boolean(email) && email_verified === true,
                name: name ?? sub,
                image: picture ?? undefined,
              };
            },
            accountSubject: ({ profile }) => String(profile.sub),
            scopes: requiredScopes,
            pkce: true,
            requireIdTokenVerification: true,
            disableProviderLogout: true,
          },
        ],
      }),
      jwt({
        jwks: {
          keyPairConfig: { alg: "RS256" },
          rotationInterval: 60 * 60 * 24 * 30,
          gracePeriod: 60 * 60 * 24 * 7,
        },
        jwt: {
          issuer: config.baseURL,
          audience: config.apiURL,
          // A duration string: a number here would be an absolute exp timestamp.
          expirationTime: "15m",
          // Authorization uses only `sub`, so the token carries no email, name or roles.
          definePayload: ({ session }) => ({ sid: session.id }),
          getSubject: async ({ user }): Promise<string> =>
            sharedAuthSubject((await auth.$context).internalAdapter.findAccounts(user.id)),
        },
        disableSettingJwtHeader: true,
      }),
    ],
  });

  return auth;
}

type Auth = ReturnType<typeof createAuth>;

const instances = new WeakMap<AuthEnvironment, Auth>();

/** Serves /api/auth/*. Without complete configuration it answers 503 instead of signing anyone in. */
export function authResponse(request: Request, env: AuthEnvironment): Promise<Response> | Response {
  let auth = instances.get(env);

  if (!auth) {
    try {
      const config = readAuthConfig(env);

      if (!env.DB) {
        throw new AuthConfigurationError("Missing DB binding");
      }

      auth = createAuth(config, env.DB);
    } catch (error) {
      if (error instanceof AuthConfigurationError) {
        return Response.json(
          { code: "AUTH_CONFIGURATION_ERROR", message: error.message },
          { status: 503, headers: { "Cache-Control": "no-store" } },
        );
      }

      throw error;
    }

    instances.set(env, auth);
  }

  return auth.handler(request);
}
