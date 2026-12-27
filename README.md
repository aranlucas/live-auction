# Gavel Live

Gavel Live is an original, Whatnot-inspired live-commerce auction demo. Sellers run timed auctions, bidders submit offers, and viewers follow saved changes over WebSockets. The API uses Cloudflare Workers, Hono, and Durable Objects; the web client uses React and TanStack Start. See the [OpenAPI contract](openapi.yaml) and the [system design interview](SYSTEM_DESIGN.md).

The hosted demo is offline. Production is invite-only.

![Red and gold bidding paddles around an auction gavel under the spotlights.](docs/images/cover.jpg)

## Run locally

Requires Node.js 26 or later (see `.node-version`) and the pnpm version in the root `package.json`.

```sh
pnpm install
pnpm dev                        # https://api.live-auction.localhost
pnpm --filter gavel-live-web dev # https://live-auction.localhost, in another terminal
```

`pnpm --filter gavel-live-web dev` runs under `varlock run` (`apps/web/.env.schema`), which reads `BETTER_AUTH_SECRET`, `BETTER_AUTH_CLIENT_ID` and `BETTER_AUTH_CLIENT_SECRET` from the `/live-auction` folder of our Infisical (`dev` environment). Set `NO_INFISICAL=true` and supply the values in an ignored `.env.local` to work without it.

Both use Portless, which may ask for permission to bind port 443 and trust a local certificate on first use. The client defaults to the offline staging API; select the local API under **Room setup → Advanced setup**.

## Check

```sh
pnpm exec e2e-web install chromium --with-deps # Fresh Linux machines only
pnpm check
```

This includes `pnpm test:e2e`, which runs a loopback Worker and browser suite with synthetic accounts. Leave port 3000 free. Run `pnpm openapi` after changing `src/model.ts`.

## Deploy

1. On [Account operator](https://auth.lucasarango.space/account/operator), create a confidential web client with authorization code, PKCE S256, HTTP Basic, scopes `openid profile email`, no post-logout URL, and callback `https://gavel-live-web.aranlucas.workers.dev/api/auth/callback/sidequest`.
2. Create the D1 database `gavel-live-web-auth`, bound as `DB` on the web Worker and `AUTH_DB` on the production API Worker. Apply [0001_better_auth.sql](apps/web/migrations/0001_better_auth.sql) once.
3. On `gavel-live-web`, set the secrets `BETTER_AUTH_CLIENT_ID`, `BETTER_AUTH_CLIENT_SECRET`, and a random `BETTER_AUTH_SECRET` (at least 32 characters).
4. On `cloudflare-live-auction`, set `AUCTION_SELLER_SUBS`, `AUCTION_BIDDER_SUBS`, and `AUCTION_VIEWER_SUBS` to comma-separated shared user IDs, or a space for an empty list. Add each web origin to `WEB_ORIGINS`.
5. Staging needs its own demo keys: run `pnpm auth:keygen`, then set `.auction-auth-private.jwk` as `DEMO_AUTH_PRIVATE_JWK` and `.auction-auth-public.jwks.json` as `DEMO_TOKEN_JWKS` on `cloudflare-live-auction-staging`. Keep demo issuance disabled in production.

Preview with `pnpm deploy:dry-run`, then run `pnpm deploy:staging` or `pnpm deploy` for the API and `pnpm --filter gavel-live-web deploy` for the web client.

Never commit private signing keys, access tokens, `.dev.vars`, or other credentials. See [Security](SECURITY.md) for credential handling and vulnerability reports.
