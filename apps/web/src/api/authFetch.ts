/**
 * The fetch every API call goes through. On a 401 it refreshes the session once, shared by all
 * concurrent requests and all tabs, then retries the request once.
 *
 * Single flight: refreshes run under one Web Lock, and a counter in localStorage records each
 * successful refresh. A request whose counter value changed while it was in flight (another
 * request or tab refreshed meanwhile) just retries, so the refresh token rotates once per expiry.
 */

const LOCK_NAME = "ygg-session-refresh";
const GENERATION_KEY = "ygg.session.generation";

export interface AuthFetchOptions {
  fetch?: typeof fetch;
  locks?: LockManager;
  storage?: Storage;
  /** The session is gone (the refresh was refused); the app returns to sign-in. */
  onSessionEnded: () => void;
}

export function createAuthFetch({
  fetch: baseFetch = globalThis.fetch.bind(globalThis),
  locks = navigator.locks,
  storage = localStorage,
  onSessionEnded,
}: AuthFetchOptions): (request: Request) => Promise<Response> {
  const generation = () => readGeneration(storage);

  /** True when the session is usable again, false when it has ended. */
  async function refresh(seen: number, url: string): Promise<boolean | undefined> {
    return locks.request(LOCK_NAME, async () => {
      if (generation() !== seen) return true;
      const response = await baseFetch(
        new Request(new URL("/v1/auth/refresh", url), { method: "POST", credentials: "include" }),
      );
      if (response.ok) {
        storage.setItem(GENERATION_KEY, String(seen + 1));
        return true;
      }
      // 401 means the refresh token is missing, expired, revoked or reused. Anything else
      // (a 5xx, a 429) is transient: keep the session and let the caller see the 401.
      return response.status === 401 ? false : undefined;
    });
  }

  return async (request) => {
    if (isAuthCeremony(request.url)) return baseFetch(request);
    const seen = generation();
    const retry = request.clone();
    const response = await baseFetch(request);
    if (response.status !== 401) return response;

    const usable = await refresh(seen, request.url);
    if (usable) return baseFetch(retry);
    if (usable === false) onSessionEnded();
    return response;
  };
}

function readGeneration(storage: Storage): number {
  return Number(storage.getItem(GENERATION_KEY) ?? 0) || 0;
}

/** Sign-in, refresh and sign-out answer 401 for their own reasons; never refresh around them. */
function isAuthCeremony(url: string): boolean {
  return new URL(url).pathname.startsWith("/v1/auth/");
}
