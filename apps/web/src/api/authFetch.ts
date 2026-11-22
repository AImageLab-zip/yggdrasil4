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
  /**
   * The session is gone (the refresh was refused); the app returns to sign-in. `byOperator`:
   * an operator ended it, which the sign-in page says.
   */
  onSessionEnded: (byOperator: boolean) => void;
}

export function createAuthFetch({
  fetch: baseFetch = globalThis.fetch.bind(globalThis),
  locks = navigator.locks,
  storage = localStorage,
  onSessionEnded,
}: AuthFetchOptions): (request: Request) => Promise<Response> {
  const generation = () => readGeneration(storage);

  /**
   * True when the session is usable again, "operator" or false when it has ended (by an
   * operator, or otherwise).
   */
  async function refresh(seen: number, url: string): Promise<boolean | "operator" | undefined> {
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
      if (response.status !== 401) return undefined;
      return (await problemType(response)) === OPERATOR ? "operator" : false;
    });
  }

  return async (request) => {
    if (isAuthCeremony(request.url)) return baseFetch(request);
    const seen = generation();
    const retry = request.clone();
    const response = await baseFetch(request);
    if (response.status !== 401) return response;

    const usable = await refresh(seen, request.url);
    if (usable === true) return baseFetch(retry);
    if (usable !== undefined) onSessionEnded(usable === "operator");
    return response;
  };
}

const OPERATOR = "urn:ygg:problem:session-ended-by-operator";

async function problemType(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    const type = typeof body === "object" && body !== null ? Reflect.get(body, "type") : undefined;
    return typeof type === "string" ? type : undefined;
  } catch {
    return undefined;
  }
}

function readGeneration(storage: Storage): number {
  return Number(storage.getItem(GENERATION_KEY) ?? 0) || 0;
}

/** Sign-in, refresh and sign-out answer 401 for their own reasons; never refresh around them. */
function isAuthCeremony(url: string): boolean {
  return new URL(url).pathname.startsWith("/v1/auth/");
}
