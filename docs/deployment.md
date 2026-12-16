# Deployment guide

The API and web client are separate Cloudflare Workers. Their `cloudflare.config.ts` files define
the Durable Object bindings, rate limiters, runtime settings, and deployment environments:

- API: [`cloudflare.config.ts`](../cloudflare.config.ts)
- Web client: [`apps/web/cloudflare.config.ts`](../apps/web/cloudflare.config.ts)

## Configure authentication and origins

1. On [Account operator](https://auth.aranlucas.workers.dev/account/operator), use **Create client** for **Gavel Live**, a confidential web client with authorization code, PKCE S256, client_secret_basic and scopes `openid profile email`. Register exactly `https://gavel-live-web.aranlucas.workers.dev/api/auth/callback/sidequest`. Logout ends only the local session. Leave post-logout URLs empty. Staging uses only the isolated demo. Local tests mock discovery and need no client.
2. Create D1 database `gavel-live-web-auth` for the web Worker's `DB` binding and apply [0001_better_auth.sql](../apps/web/migrations/0001_better_auth.sql) once there. Set Worker secrets `BETTER_AUTH_CLIENT_ID`, `BETTER_AUTH_CLIENT_SECRET` and a fresh random `BETTER_AUTH_SECRET` (at least 32 characters) on `gavel-live-web`. The committed `BETTER_AUTH_URL` is `https://gavel-live-web.aranlucas.workers.dev` and `AUCTION_API_URL` is `https://cloudflare-live-auction.aranlucas.workers.dev`.
3. Production is invite-only. There is no public signup. Every bidder, seller and viewer needs an existing shared account. For each new participant, in sidequest-labs/auth set `D1_ACCOUNT_ID`, `D1_DATABASE_ID` and `D1_API_TOKEN` for Auth's remote D1, then run `pnpm run create-user person@example.test "Display Name"` without --admin. Store the generated password in a password manager and share it securely with that participant.
4. Use the shared user IDs (OIDC `sub`) from Auth. Set comma-separated Worker secrets `AUCTION_SELLER_SUBS`, `AUCTION_BIDDER_SUBS` and `AUCTION_VIEWER_SUBS` on `cloudflare-live-auction`. Use a space for an empty list. All listed participants may watch. The API config pins `ACCOUNT_TOKEN_ISSUER` to the web origin, `ACCOUNT_TOKEN_AUDIENCE` to the API origin and `ACCOUNT_TOKEN_JWKS_URL` to the web origin plus `/api/auth/jwks`. No Auth resource registration or identity mapping is needed. Production had no trusted signing key and returned 503. Staging auction IDs and actors remain unchanged.

The staging environment enables `DEMO_MODE`; production disables it. Staging demo routes sign
15-minute, auction-scoped tokens with the `DEMO_AUTH_PRIVATE_JWK` Worker secret. Set that secret
for staging with the Cloudflare CLI:

```sh
pnpm exec cf workers secrets bulk --worker cloudflare-live-auction-staging \
  --file <(node -e 'process.stdout.write(JSON.stringify({ DEMO_AUTH_PRIVATE_JWK: { type: "secret_text", text: require("fs").readFileSync(".auction-auth-private.jwk", "utf8") } }))')
```

This reads the private JWK from `.auction-auth-private.jwk` without putting it in a command
argument. Its `kid` and key pair must match a public key in `STAGING_DEMO_JWKS`. Generate a pair
with `pnpm auth:keygen`; the command prints the public `publicJwksValue` and writes the private key
to an ignored file. If rotating the demo key, deploy the matching public JWKS and private secret
together. Production does not need this secret while demo mode stays disabled.

Add each deployed web-client origin to `WEB_ORIGINS`, including any custom domains. Origins must
match exactly, including scheme and port. The API only applies CORS to `/v1/*` routes.

## Deploy

Authenticate the Cloudflare CLI for the account that owns the configured Workers, then run the
appropriate commands from the repository root:

```sh
pnpm deploy:dry-run
pnpm deploy:staging
pnpm deploy
```

`pnpm deploy:dry-run` builds and dry-runs both API environments. `pnpm deploy:staging` deploys the
API staging environment, and `pnpm deploy` deploys the API production environment. Deploy the web
client separately:

```sh
pnpm --filter gavel-live-web deploy:dry-run
pnpm --filter gavel-live-web deploy
```

These scripts build with the Cloudflare Vite plugin before deployment. Review the Durable Object
and rate-limit bindings and authentication values in each mode before changing configuration.

The [CI workflow](../.github/workflows/ci.yml) runs checks and deployment dry runs, without deploying
Workers. See [Development](development.md#browser-ci) for loopback integration checks.
