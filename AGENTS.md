## Scripts: native first

Before adding a script file (`scripts/`, `bin/`, `tools/`, root `*.sh|*.py|*.mjs`) or a package script that runs one, take the first rung that works:

1. A flag or subcommand of a tool the repo already uses (`<tool> --help`).
2. Declarative config for that tool (`cloudflare.config.ts`, `vite.config.ts`, `oxfmt.config.ts`, `pnpm-workspace.yaml`, `vitest.config.ts`, `apps/web/vite.config.ts`, `apps/web/vitest.config.ts`).
3. A maintained plugin for that tool.
4. A one-line package.json script that calls a native command.
5. A test in the existing runner (Vitest), for anything that asserts.
6. A custom script, only for behavior specific to this repo. Its first comment names the native rung it couldn't use and why. It has a test in the existing runner, and the PR that adds it quotes that comment.

## Code: libraries first

Before hand-writing general-purpose code, use a well-maintained library: actively released, widely adopted, typed, and a fit for this stack. Reach for one already in the dependencies first. Write custom code for domain logic and for the glue no library covers. A PR that adds a dependency says why it was picked; a PR that hand-writes something a library covers names the library and why it didn't fit.

- API routing and validated OpenAPI contracts → hono with @hono/zod-openapi.
- JWT signing and verification → jose.
- Web server state → TanStack Query (@tanstack/react-query).
- Web forms → @tanstack/react-form with zod schemas.

## Tests: behavior first

- Before adding a test, name the specific behavior, the credible mistake it catches, and how the expected result follows independently from the contract.
- Prefer small, fast, reliable tests with failures that identify the broken behavior. Use integration or E2E tests for interactions an isolated test cannot establish.
- Do not reproduce implementation logic in assertions or mocks.
- Protect observable contracts so tests survive behavior-preserving refactors.
- Distinguish temporary development scaffolding from checks worth maintaining.
- Never delete or weaken a failing test just to make the suite pass.

## Local verification

After `pnpm install --frozen-lockfile`, run `pnpm check` (about two minutes with cached Chromium).
It covers types, lint, formatting, OpenAPI drift, tests, builds, deploy dry runs and the loopback
integration and browser suites. Leave port 3000 free. See [Linux setup](docs/development.md#integration-and-browser-tests).
It does not deploy or verify hosted services or real accounts.
