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
which is offline. Use **Room setup → Advanced setup** to enter a different API URL and auction ID.

## Create local test credentials

Run the loopback Worker and browser suite below for synthetic accounts. Only the loopback development UI exposes test token fields. The web auth tests use in-memory SQLite and a local mock provider. Production setup is documented in [Deployment](deployment.md).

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

Despite its historical name, `pnpm test:production -- http://127.0.0.1:8787 --no-report` now exercises the loopback e2e Worker only. It writes synthetic auctions. Omit `--no-report` to generate HTML.
