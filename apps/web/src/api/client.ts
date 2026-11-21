import createClient from "openapi-fetch";
import { createAuthFetch } from "./authFetch.ts";
import type { components, paths } from "./schema.d.ts";

export type Schemas = components["schemas"];
export type Problem = Schemas["Problem"];
export type Me = Schemas["Me"];

/**
 * Fired when the session has ended under the app (revoked, expired, or reused refresh token): an
 * `ended` event, or `ended-by-operator` when an operator ended it.
 */
export const sessionEvents = new EventTarget();

export const api = createClient<paths>({
  baseUrl: globalThis.location?.origin,
  fetch: createAuthFetch({
    onSessionEnded: (byOperator) =>
      sessionEvents.dispatchEvent(new Event(byOperator ? "ended-by-operator" : "ended")),
  }),
});

/** A failed API call: the problem+json body, the status, and `Retry-After` when sent. */
export class ApiError extends Error {
  readonly status: number;
  /** The problem slug: `urn:ygg:problem:otp-invalid` → `otp-invalid`. */
  readonly slug: string;
  readonly retryAfterSeconds: number | undefined;
  /** Per-member problems of a 422, with JSON pointers into the request body. */
  readonly errors: readonly Schemas["InvalidParam"][];
  /** The server's request ID (`X-Request-ID`), to quote when reporting an unexpected error. */
  readonly requestId: string | undefined;

  constructor(response: Response, problem: unknown) {
    const body = isProblem(problem) ? problem : undefined;
    super(body?.detail ?? body?.title ?? `HTTP ${response.status}`);
    this.name = "ApiError";
    this.status = response.status;
    this.slug = body?.type.replace(/^urn:ygg:problem:/, "") ?? "";
    const retryAfter = Number(response.headers.get("Retry-After"));
    this.retryAfterSeconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined;
    this.errors = body?.errors ?? [];
    this.requestId = response.headers.get("X-Request-ID") ?? undefined;
  }
}

function isProblem(value: unknown): value is Problem {
  return typeof value === "object" && value !== null && typeof (value as Problem).type === "string";
}

/** Unwraps an openapi-fetch result: the data, or an `ApiError`. */
export function unwrap<T>(result: { data?: T; error?: unknown; response: Response }): T {
  if (!result.response.ok) throw new ApiError(result.response, result.error);
  return result.data as T;
}
