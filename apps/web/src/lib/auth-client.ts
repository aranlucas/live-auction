import { createAuthClient } from "better-auth/react";

/** Browser client for this app's own Better Auth instance at /api/auth. */
export const authClient = createAuthClient({
  fetchOptions: { customFetchImpl: (input, init) => fetch(input, init) },
});
