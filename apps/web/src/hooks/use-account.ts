import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AUTH_PROVIDER, fetchAccountToken } from "#/lib/account";
import { authClient } from "#/lib/auth-client";

// Account tokens expire after 15 minutes; refresh well before that.
const TOKEN_REFRESH_MS = 10 * 60_000;

// After a failed refresh, try again while the current token still works.
const TOKEN_RETRY_MS = 30_000;

export function useAccount() {
  const queryClient = useQueryClient();
  const session = authClient.useSession();
  const sessionId = session.data?.session.id;

  const tokenQuery = useQuery({
    queryKey: ["account-token", sessionId],
    queryFn: ({ signal }) => fetchAccountToken(signal),
    enabled: Boolean(sessionId),
    staleTime: TOKEN_REFRESH_MS,
    refetchInterval: (query) =>
      query.state.status === "error" ? TOKEN_RETRY_MS : TOKEN_REFRESH_MS,
    retry: false,
  });

  const signIn = useCallback(async () => {
    const result = await authClient.signIn.social({
      provider: AUTH_PROVIDER,
      callbackURL: window.location.href,
    });

    if (result.error) {
      throw new Error(result.error.message ?? "Sign-in is unavailable");
    }
  }, []);

  const signOut = useCallback(async () => {
    const result = await authClient.signOut();

    if (result.error) {
      throw new Error(result.error.message ?? "Sign-out failed");
    }

    queryClient.removeQueries({ queryKey: ["account-token"] });
  }, [queryClient]);

  return {
    pending: session.isPending,
    user: session.data?.user ?? null,
    token: sessionId ? tokenQuery.data : undefined,
    tokenError: tokenQuery.error,
    signIn,
    signOut,
  };
}

export type Account = ReturnType<typeof useAccount>;
