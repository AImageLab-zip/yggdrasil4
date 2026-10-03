import {
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
} from "@simplewebauthn/browser";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { api, type Me, unwrap } from "../api/client.ts";

/** The signed-in account, or null when there is no session. */
export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: async (): Promise<Me | null> => {
    const result = await api.GET("/v1/me");
    if (result.response.status === 401) return null;
    return unwrap(result);
  },
  staleTime: Number.POSITIVE_INFINITY,
});

export const sessionsQuery = queryOptions({
  queryKey: ["me", "sessions"],
  queryFn: async () => unwrap(await api.GET("/v1/me/sessions")),
});

export const passkeysQuery = queryOptions({
  queryKey: ["me", "passkeys"],
  queryFn: async () => unwrap(await api.GET("/v1/me/passkeys")),
});

/** Runs the WebAuthn ceremony with any passkey of this site and opens a session. */
export async function signInWithPasskey(): Promise<Me> {
  const { challengeId, options } = unwrap(await api.POST("/v1/auth/passkey/options"));
  const credential = await startAuthentication({
    optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON,
  });
  return unwrap(
    await api.POST("/v1/auth/passkey/verify", {
      body: { challengeId, credential: { ...credential } },
    }),
  );
}

export async function signOut(queryClient: QueryClient): Promise<void> {
  try {
    await api.POST("/v1/auth/logout");
  } finally {
    queryClient.clear();
    queryClient.setQueryData(meQuery.queryKey, null);
  }
}
