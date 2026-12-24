import {
  createLocalJWKSet,
  createRemoteJWKSet,
  decodeJwt,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from "jose";
import { z } from "zod";
import { ACTOR_ROLES, actorSchema, type Actor, type ActorRole } from "./model";
import { AUTH_SUBPROTOCOL_PREFIX, parseWebSocketProtocols } from "./realtime-protocol";

/**
 * The API trusts two kinds of bearer token, told apart by their issuer.
 *
 * Account tokens come from the web app's Better Auth instance after a person signs in with the
 * shared auth. Their `sub` is that person's shared-auth user ID, and the AUCTION_*_SUBS lists
 * decide what they may do. Role claims inside an account token are ignored.
 *
 * Demo tokens come from staging's anonymous /v1/demo-session route. They carry a role and an
 * auction scope, and are trusted only while DEMO_MODE is enabled.
 */
export interface AuthEnvironment {
  readonly AUTH_DB?: D1Database;
  readonly E2E_SESSIONS?: string;
  readonly ENVIRONMENT?: string;
  readonly ACCOUNT_TOKEN_ISSUER?: string;
  readonly ACCOUNT_TOKEN_AUDIENCE?: string;
  readonly ACCOUNT_TOKEN_JWKS_URL?: string;
  readonly ACCOUNT_TOKEN_JWKS?: string;
  readonly AUCTION_SELLER_SUBS?: string;
  readonly AUCTION_BIDDER_SUBS?: string;
  readonly AUCTION_VIEWER_SUBS?: string;
  readonly DEMO_MODE?: string;
  readonly DEMO_TOKEN_ISSUER?: string;
  readonly DEMO_TOKEN_AUDIENCE?: string;
  readonly DEMO_TOKEN_JWKS?: string;
}

const PARTICIPANT_LISTS = {
  seller: "AUCTION_SELLER_SUBS",
  bidder: "AUCTION_BIDDER_SUBS",
  viewer: "AUCTION_VIEWER_SUBS",
} as const satisfies Record<ActorRole, keyof AuthEnvironment>;

// The web app signs account tokens for 15 minutes; refuse any token older than this, whatever its exp.
const ACCOUNT_TOKEN_MAX_AGE = "15m";

const subjectSchema = actorSchema.shape.id;

const demoClaimsSchema = z.object({
  sub: subjectSchema,
  role: z.enum(ACTOR_ROLES),
  auctionId: actorSchema.shape.auctionId.unwrap(),
});

const jwksSchema = z.strictObject({
  keys: z.array(z.record(z.string(), z.unknown())).min(1),
});

const verifierCache = new Map<string, JWTVerifyGetKey>();

export class AuthenticationError extends Error {
  constructor(
    readonly code: "UNAUTHENTICATED" | "NOT_A_PARTICIPANT" | "AUTH_CONFIGURATION_ERROR",
    message: string,
  ) {
    super(message);
  }
}

interface TokenTrust {
  issuer: string;
  audience: string;
  verifier: JWTVerifyGetKey;
}

export async function authenticate(request: Request, env: AuthEnvironment): Promise<Actor> {
  const token = extractBearerToken(request);

  if (!token) {
    throw new AuthenticationError(
      "UNAUTHENTICATED",
      "Sign in, or provide a Bearer token or the authenticated WebSocket subprotocol",
    );
  }

  if (
    env.E2E_SESSIONS === "synthetic" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(new URL(request.url).hostname)
  ) {
    throw invalidToken();
  }

  const demo = demoTrust(env);
  const account = accountTrust(env, demo);

  if (!account && !demo) {
    throw new AuthenticationError(
      "AUTH_CONFIGURATION_ERROR",
      "Sign-in is not configured: set ACCOUNT_TOKEN_ISSUER, ACCOUNT_TOKEN_AUDIENCE and ACCOUNT_TOKEN_JWKS_URL",
    );
  }

  const issuer = unverifiedIssuer(token);

  if (account && issuer === account.issuer) {
    const payload = await verify(token, account, {
      requiredClaims: ["sub", "exp", "iat", "sid"],
      maxTokenAge: ACCOUNT_TOKEN_MAX_AGE,
    });

    const actor = accountActor(payload, env);
    const active = await activeSessions([actor], env);

    if (!actor.sid || !active.has(actor.sid)) {
      throw invalidToken();
    }

    return actor;
  }

  if (demo && issuer === demo.issuer) {
    const payload = await verify(token, demo, { requiredClaims: ["sub", "exp"] });
    const claims = demoClaimsSchema.safeParse(payload);

    if (!claims.success) {
      throw invalidToken();
    }

    return actorSchema.parse({
      id: claims.data.sub,
      expiresAt: Number(payload.exp) * 1000,
      roles: [claims.data.role],
      auctionId: claims.data.auctionId,
    });
  }

  throw invalidToken();
}

function accountActor(payload: JWTPayload, env: AuthEnvironment): Actor {
  const subject = subjectSchema.safeParse(payload.sub);

  if (!subject.success) {
    throw invalidToken();
  }

  const roles = participantRoles(env).get(subject.data);

  if (!roles) {
    throw new AuthenticationError(
      "NOT_A_PARTICIPANT",
      `Account ${subject.data} is not an auction participant. Ask the operator to add this account ID.`,
    );
  }

  const sid = z.string().min(1).safeParse(payload.sid);

  if (!sid.success) {
    throw invalidToken();
  }

  return actorSchema.parse({
    id: subject.data,
    roles,
    sid: sid.data,
    expiresAt: Number(payload.exp) * 1000,
  });
}

export const ACTIVE_SESSION_SQL = `
 SELECT s.id FROM json_each(?) AS pair
 JOIN session s ON s.id=json_extract(pair.value,'$[0]')
 JOIN account a ON a.userId=s.userId AND a.providerId='sidequest'
 WHERE a.accountId=json_extract(pair.value,'$[1]')
 AND CASE WHEN typeof(s.expiresAt)='text' THEN unixepoch(s.expiresAt)*1000 ELSE s.expiresAt END > ?
 `;

// Query the primary on every authorization. A subject can have multiple sessions, so
// match both the session ID and its linked Sidequest subject in the same query.
export async function activeSessions(
  actors: readonly Actor[],
  env: AuthEnvironment,
): Promise<Set<string>> {
  const active = new Set<string>();

  const participants = actors.some((actor) => actor.sid)
    ? participantRoles(env)
    : new Map<string, ActorRole[]>();

  const accounts = actors.filter((actor) => actor.sid && participants.has(actor.id));

  if (!accounts.length) {
    return active;
  }

  if (
    env.ENVIRONMENT === "test" &&
    env.E2E_SESSIONS === "synthetic" &&
    env.ACCOUNT_TOKEN_ISSUER === "https://auction.test"
  ) {
    return new Set(
      accounts.flatMap((actor) => (actor.sid === "sid-" + actor.id ? [actor.sid] : [])),
    );
  }

  if (!env.AUTH_DB) {
    throw new AuthenticationError("AUTH_CONFIGURATION_ERROR", "Missing AUTH_DB binding");
  }

  const pairs = accounts.map((actor) => [actor.sid, actor.id]);

  const rows = await env.AUTH_DB.prepare(ACTIVE_SESSION_SQL)
    .bind(JSON.stringify(pairs), Date.now())
    .all<SessionRow>();

  return new Set(rows.results.map((row) => row.id));
}

interface SessionRow {
  id: string;
}

/** Maps each allowed shared-auth `sub` to its roles. A person may appear in several lists. */
function participantRoles(env: AuthEnvironment): Map<string, ActorRole[]> {
  const participants = new Map<string, ActorRole[]>();

  for (const role of ACTOR_ROLES) {
    const name = PARTICIPANT_LISTS[role];

    for (const subject of (env[name] ?? "").split(/[\s,]+/).filter(Boolean)) {
      if (!subjectSchema.safeParse(subject).success) {
        throw new AuthenticationError(
          "AUTH_CONFIGURATION_ERROR",
          `${name} contains an entry that is not a shared-auth user ID`,
        );
      }

      const roles = participants.get(subject) ?? [];

      if (!roles.includes(role)) {
        participants.set(subject, [...roles, role]);
      }
    }
  }

  if (participants.size === 0) {
    throw new AuthenticationError(
      "AUTH_CONFIGURATION_ERROR",
      "No participants are configured: list shared-auth user IDs in AUCTION_SELLER_SUBS, AUCTION_BIDDER_SUBS or AUCTION_VIEWER_SUBS",
    );
  }

  return participants;
}

function accountTrust(env: AuthEnvironment, demo: TokenTrust | null): TokenTrust | null {
  const issuer = env.ACCOUNT_TOKEN_ISSUER?.trim() ?? "";

  if (!issuer) {
    return null;
  }

  const audience = env.ACCOUNT_TOKEN_AUDIENCE?.trim() ?? "";

  if (!audience) {
    throw new AuthenticationError(
      "AUTH_CONFIGURATION_ERROR",
      "ACCOUNT_TOKEN_AUDIENCE is required when ACCOUNT_TOKEN_ISSUER is set",
    );
  }

  if (demo?.issuer === issuer) {
    throw new AuthenticationError(
      "AUTH_CONFIGURATION_ERROR",
      "DEMO_TOKEN_ISSUER must differ from ACCOUNT_TOKEN_ISSUER",
    );
  }

  const inlineJwks = env.ACCOUNT_TOKEN_JWKS?.trim() ?? "";

  return {
    issuer,
    audience,
    verifier: inlineJwks
      ? localVerifier(inlineJwks, "ACCOUNT_TOKEN_JWKS")
      : remoteVerifier(env.ACCOUNT_TOKEN_JWKS_URL?.trim() ?? ""),
  };
}

function demoTrust(env: AuthEnvironment): TokenTrust | null {
  if (env.DEMO_MODE !== "enabled") {
    return null;
  }

  const issuer = env.DEMO_TOKEN_ISSUER?.trim() ?? "";
  const audience = env.DEMO_TOKEN_AUDIENCE?.trim() ?? "";

  if (!issuer || !audience) {
    throw new AuthenticationError(
      "AUTH_CONFIGURATION_ERROR",
      "DEMO_MODE needs DEMO_TOKEN_ISSUER and DEMO_TOKEN_AUDIENCE",
    );
  }

  return {
    issuer,
    audience,
    verifier: localVerifier(env.DEMO_TOKEN_JWKS?.trim() ?? "", "DEMO_TOKEN_JWKS"),
  };
}

interface VerificationOptions {
  requiredClaims: string[];
  maxTokenAge?: string;
}

async function verify(
  token: string,
  trust: TokenTrust,
  options: VerificationOptions,
): Promise<JWTPayload> {
  try {
    const { payload } = await jwtVerify(token, trust.verifier, {
      issuer: trust.issuer,
      audience: trust.audience,
      algorithms: ["RS256"],
      ...options,
    });

    return payload;
  } catch {
    throw invalidToken();
  }
}

function unverifiedIssuer(token: string): string | undefined {
  try {
    return decodeJwt(token).iss;
  } catch {
    throw invalidToken();
  }
}

function invalidToken(): AuthenticationError {
  return new AuthenticationError("UNAUTHENTICATED", "The access token is invalid or expired");
}

function extractBearerToken(request: Request): string | null {
  const authorization = request.headers.get("Authorization");

  if (authorization?.startsWith("Bearer ")) {
    return authorization.slice("Bearer ".length);
  }

  const authProtocol = parseWebSocketProtocols(request.headers.get("Sec-WebSocket-Protocol")).find(
    (protocol) => protocol.startsWith(AUTH_SUBPROTOCOL_PREFIX),
  );

  return authProtocol ? authProtocol.slice(AUTH_SUBPROTOCOL_PREFIX.length) : null;
}

function remoteVerifier(jwksUrl: string): JWTVerifyGetKey {
  const cacheKey = `remote:${jwksUrl}`;
  const cached = verifierCache.get(cacheKey);

  if (cached) {
    return cached;
  }

  let url: URL;

  try {
    url = new URL(jwksUrl);
  } catch {
    throw new AuthenticationError(
      "AUTH_CONFIGURATION_ERROR",
      "ACCOUNT_TOKEN_JWKS_URL must be the web app's /api/auth/jwks URL",
    );
  }

  const loopback =
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.hostname.endsWith(".localhost");

  if (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) {
    throw new AuthenticationError(
      "AUTH_CONFIGURATION_ERROR",
      "ACCOUNT_TOKEN_JWKS_URL must use HTTPS",
    );
  }

  const verifier = createRemoteJWKSet(url);
  verifierCache.set(cacheKey, verifier);

  return verifier;
}

function localVerifier(jwks: string, name: string): JWTVerifyGetKey {
  const cacheKey = `local:${jwks}`;
  const cached = verifierCache.get(cacheKey);

  if (cached) {
    return cached;
  }

  try {
    const verifier = createLocalJWKSet(jwksSchema.parse(JSON.parse(jwks)));
    verifierCache.set(cacheKey, verifier);

    return verifier;
  } catch {
    throw new AuthenticationError("AUTH_CONFIGURATION_ERROR", `${name} is missing or invalid`);
  }
}
