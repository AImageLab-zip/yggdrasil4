/**
 * Retrying a load that can fail for a passing reason: the crypto worker's module on a flaky
 * network, or a dev server that dropped the request (`net::ERR_NETWORK_CHANGED`).
 */

export interface RetryOptions {
  /** Tries in all, the first included. */
  readonly attempts?: number;
  /** The wait before the second try; it doubles before each next one. */
  readonly baseMs?: number;
  /** Whether a failure is worth another try; the others are thrown at once. */
  readonly retryable?: (error: unknown) => boolean;
  /** Runs before each new try, to drop what the failed one left (a dead worker). */
  readonly onRetry?: (error: unknown, attempt: number) => void;
  readonly sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** `load()`, tried again with exponential backoff while it fails retryably; the last error otherwise. */
export async function retryWithBackoff<T>(
  load: (attempt: number) => Promise<T>,
  { attempts = 4, baseMs = 500, retryable = () => true, onRetry, sleep = wait }: RetryOptions = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await load(attempt);
    } catch (error) {
      if (attempt >= attempts || !retryable(error)) throw error;
      onRetry?.(error, attempt);
      await sleep(baseMs * 2 ** (attempt - 1));
    }
  }
}
