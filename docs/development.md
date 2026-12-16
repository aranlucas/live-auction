# Development guide

Use Node.js 26 or later and the pnpm version declared in the root `package.json`. Install
dependencies from the repository root so the pnpm workspace links the shared API model into the
web app:

```sh
pnpm install
```

## Start the API and web app

Run the API in one terminal:

```sh
pnpm dev
```

The API is available at `https://api.live-auction.localhost`. In a second terminal, start the
browser client:

```sh
pnpm --filter gavel-live-web dev
```

The web app is available at `https://live-auction.localhost`. Both services use Portless; its first
run may ask to bind port 443 and trust a local certificate. The client defaults to the staging API,
which is offline. Use **Room setup → Advanced setup** to enter a different API URL and auction
credentials.

## Create local test credentials

The local API config uses the default issuer `https://cloudflare-live-auction.example` and audience
`cloudflare-live-auction`. It trusts no signing key by default, so authenticated routes return
`503 AUTH_CONFIGURATION_ERROR` until `.dev.vars` sets `AUTH_JWKS_JSON`. To issue local tokens and
create local demo sessions, generate a keypair and configure the local API to verify the matching
public key:

```sh
pnpm auth:keygen
```

The command writes `.auction-auth-private.jwk` and `.auction-auth-public.jwks.json` in the root and
prints a `publicJwksValue` containing the public JWKS. Copy that public JWKS into the root `.dev.vars`
as `AUTH_JWKS_JSON`, and copy the private JWK from `.auction-auth-private.jwk` into the same file as
`DEMO_AUTH_PRIVATE_JWK`. `.dev.vars` and both key files are ignored by Git. Do not put the private
JWK in source control or share it.

Issue role-specific tokens with:

```sh
pnpm --silent auth:token -- --subject seller-1 --role seller
pnpm --silent auth:token -- --subject bidder-42 --role bidder
pnpm --silent auth:token -- --subject viewer-7 --role viewer
```

Tokens expire after 15 minutes by default. For another issuer, audience, or private JWK path, pass
`--issuer`, `--audience`, or `--private-jwk-path`; the API must be configured with the corresponding
issuer, audience, and public key.

The default local configuration disables demo issuance. For **Launch instant demo** against the
local API, also set `DEMO_MODE=enabled` in `.dev.vars` and restart the API. Manual role tokens do
not require demo mode. In advanced setup, use `https://api.live-auction.localhost`, a unique auction
ID, and the matching tokens. Create the lot as seller, start it, then bid.

## Checks and generated files

Run `pnpm check` for the CI job that checks, tests, builds, and dry-runs deployments. For individual
checks, use the scripts in the root and web [package files](../package.json)
([web](../apps/web/package.json)).

When changing API schemas, update `src/model.ts`, regenerate `openapi.yaml` with `pnpm openapi`, and
check that the web app still consumes the shared model from `cloudflare-live-auction/model`.
TanStack file routes live in `apps/web/src/routes/`; the Vite dev/build flow generates
`apps/web/src/routeTree.gen.ts`.

API unit and Durable Object tests use the Cloudflare Vitest plugin and local Worker bindings. Web
tests use scripted HTTP and WebSocket transports. They do not require the deployed staging API.

The web render smoke suite needs a compiled build:

```sh
pnpm --filter gavel-live-web build
pnpm --filter gavel-live-web test:render
```

Vitest starts and closes a local Vite preview, including cleanup after failed startup. The two
signed-out SSR cases need no credentials or auction API. `GAVEL_RENDER_BASE_URL` can instead target
an existing `127.0.0.1` preview; the suite leaves that server running.

### Browser CI

On a fresh Linux machine, install Chromium and its system libraries once:

```sh
pnpm exec e2e-web install chromium --with-deps
```

Start the isolated Worker in one terminal:

```sh
pnpm exec vite --host 127.0.0.1 --port 8787 --strictPort --mode e2e
```

In another terminal, run the browser harness:

```sh
pnpm exec tsc -p e2e/tsconfig.json
pnpm exec e2e run
```

The engine installs its pinned Chromium headless shell on first use and starts the web client.
The CI matrix also checks four historical UI regressions. Use a fresh checkout per matrix entry
when running the workflow locally, since each regression job replaces source files.

`pnpm test:production -- <worker-url>` runs a separate integration script against a deployed API.
It creates auctions with unique IDs and performs real writes, so run it only against an environment
you administer. It requires a signing key that matches that API's configured public key. Set
`AUCTION_AUTH_PRIVATE_JWK`, `AUCTION_AUTH_ISSUER`, or `AUCTION_AUTH_AUDIENCE` to override the
defaults; staging needs `AUCTION_AUTH_AUDIENCE=cloudflare-live-auction-staging`. `--no-report`
disables its HTML report.
