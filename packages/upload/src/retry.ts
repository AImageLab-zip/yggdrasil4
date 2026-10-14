/**
 * Retries with exponential backoff for uploads: network failures, timeouts, throttling and
 * server errors are retried; anything else (a refused request, a cancellation) is not.
 *
 * API errors are recognised by their shape (`ApiFailure`): the web app and the `ygg` command line
 * each have their own `ApiError` class with these members.
 */

/** What retries read of a failed API call: its status and the `Retry-After` it sent. */
export interface ApiFailure extends Error {
  readonly status: number;
  /** The problem slug: `urn:ygg:problem:stale-epoch` → `stale-epoch`. */
  readonly slug: string;
  readonly retryAfterSeconds?: number | undefined;
  /** Per-member problems of a 422, with JSON pointers into the request body. */
  readonly errors?: readonly { readonly pointer: string; readonly code: string }[];
}

/** Whether `error` is a failed API call (an `ApiError` of either client). */
export function isApiFailure(error: unknown): error is ApiFailure {
  return (
    error instanceof Error &&
    error.name === "ApiError" &&
    typeof (error as Partial<ApiFailure>).status === "number" &&
    typeof (error as Partial<ApiFailure>).slug === "string"
  );
}

/** A storage request (a presigned PUT) that failed with an HTTP status. */
export class TransferError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "TransferError";
    this.status = status;
  }
}

export interface RetryOptions {
  readonly signal?: AbortSignal;
  /** Attempts in all, the first included. */
  readonly attempts?: number;
  /** The first delay; each retry doubles it, with jitter, up to `maxDelayMs`. */
  readonly delayMs?: number;
  readonly maxDelayMs?: number;
}

export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function statusOf(error: unknown): number | undefined {
  if (isApiFailure(error) || error instanceof TransferError) return error.status;
  return undefined;
}

/** Whether `error` may go away on its own: no response at all, 408, 429 or a 5xx. */
export function isTransient(error: unknown): boolean {
  if (isAbort(error)) return false;
  // fetch rejects with a TypeError when the request never got a response.
  if (error instanceof TypeError) return true;
  const status = statusOf(error);
  return status === 408 || status === 429 || (status !== undefined && status >= 500);
}

/** Waits `ms`, or rejects with an `AbortError` as soon as `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const done = () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** Runs `operation` until it succeeds, fails for good, or runs out of attempts. */
export async function withRetry<T>(
  operation: () => Promise<T>,
  { signal, attempts = 5, delayMs = 500, maxDelayMs = 8000 }: RetryOptions = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await operation();
    } catch (error) {
      if (attempt >= attempts || !isTransient(error)) throw error;
      const backoff = Math.min(maxDelayMs, delayMs * 2 ** (attempt - 1));
      const asked =
        isApiFailure(error) && error.retryAfterSeconds ? error.retryAfterSeconds * 1000 : 0;
      await sleep(Math.max(asked, backoff * (0.5 + Math.random() / 2)), signal);
    }
  }
}
