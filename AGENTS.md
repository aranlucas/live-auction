# Agent notes

- Verify with `pnpm check` (about two minutes with cached Chromium). Leave port 3000 free. It does not deploy or verify hosted services or real accounts.
- `src/model.ts` is shared with the web client. After changing API schemas, regenerate `openapi.yaml` with `pnpm openapi`.
- API routes use `hono` with `@hono/zod-openapi`, JWTs use `jose`, web server state uses TanStack Query, and web forms use `@tanstack/react-form` with zod schemas.
- A new script (`scripts/`, `bin/`, `tools/`, root scripts, or a package script that runs one) is the last resort. First try a flag of a tool already in use, then its declarative config, a maintained plugin, a one-line package script, or a test in the existing runner. A custom script's first comment names the native option that could not do it and why. It has a test, and its PR quotes that comment.
- For general-purpose code, use a well-maintained, typed library, starting with existing dependencies. A PR that adds a dependency says why; a PR that hand-writes what a library covers names the library and why it did not fit.
- Each test names a specific behavior, a credible mistake it catches, and an independently justified expected result. Test contracts, not internal structure, and do not repeat implementation logic in assertions or mocks.
- Never delete or weaken a failing test just to make the suite pass.
