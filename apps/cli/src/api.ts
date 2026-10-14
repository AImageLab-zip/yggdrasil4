/**
 * The API as the command line reaches it: the web app's typed client (`schema.d.ts`) on the
 * server's origin, which it also sends as `Origin` (the API refuses unsafe methods without the
 * web app's), with the session's cookies kept in memory. An expired access token is refreshed once
 * with the refresh token, and the request is sent again.
 */
import createClient, { type Client } from "openapi-fetch";
import type { components, paths } from "../../web/src/api/schema.d.ts";

export type Schemas = components["schemas"];
export type Api = Client<paths>;

const ACCESS = "__Host-ygg_access";
const REFRESH = "__Host-ygg_refresh";

/** A failed API call: the problem+json body's slug and detail, and the status. */
export class ApiError extends Error {
  readonly status: number;
  /** `urn:ygg:problem:otp-invalid` → `otp-invalid`. */
  readonly slug: string;
  readonly retryAfterSeconds: number | undefined;
  readonly errors: readonly Schemas["InvalidParam"][];

  constructor(response: Response, problem: unknown) {
    const body = isProblem(problem) ? problem : undefined;
    super(body?.detail ?? body?.title ?? `HTTP ${response.status}`);
    this.name = "ApiError";
    this.status = response.status;
    this.slug = body?.type.replace(/^urn:ygg:problem:/, "") ?? "";
    const retryAfter = Number(response.headers.get("Retry-After"));
    this.retryAfterSeconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined;
    this.errors = body?.errors ?? [];
  }
}

function isProblem(value: unknown): value is Schemas["Problem"] {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Schemas["Problem"]).type === "string"
  );
}

/** Unwraps an openapi-fetch result: the data, or an `ApiError`. */
export function unwrap<T>(result: { data?: T; error?: unknown; response: Response }): T {
  if (!result.response.ok) throw new ApiError(result.response, result.error);
  return result.data as T;
}

/** A server's origin (`https://ygg.example.org`), from what the user typed. */
export function serverOrigin(server: string): string {
  const url = new URL(/^[a-z]+:\/\//i.test(server) ? server : `https://${server}`);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`not a web address: ${server}`);
  }
  return url.origin;
}

/**
 * A session on one server. `refreshToken` is the refresh cookie kept from an earlier run (the
 * credentials file); `onRefresh` hears each new one, which the server rotates on every refresh.
 */
export class Session {
  readonly api: Api;
  readonly origin: string;
  private access = "";
  private refreshToken: string;
  private refreshing: Promise<boolean> | undefined;

  constructor(
    origin: string,
    refreshToken = "",
    private readonly onRefresh: (token: string) => void | Promise<void> = () => {},
  ) {
    this.origin = origin;
    this.refreshToken = refreshToken;
    this.api = createClient<paths>({ baseUrl: origin, fetch: (request) => this.fetch(request) });
  }

  /** Whether the session holds a refresh token (it may still have expired). */
  get hasSession(): boolean {
    return this.refreshToken !== "";
  }

  private async send(request: Request): Promise<Response> {
    const headers = new Headers(request.headers);
    headers.set("origin", this.origin);
    const cookies = [
      this.access && `${ACCESS}=${this.access}`,
      this.refreshToken && `${REFRESH}=${this.refreshToken}`,
    ].filter(Boolean);
    if (cookies.length > 0) headers.set("cookie", cookies.join("; "));
    const response = await fetch(new Request(request, { headers }));
    for (const header of response.headers.getSetCookie()) {
      const pair = header.split(";", 1)[0] ?? "";
      const at = pair.indexOf("=");
      const name = pair.slice(0, at);
      const value = pair.slice(at + 1);
      if (name === ACCESS) this.access = value;
      if (name === REFRESH && value !== this.refreshToken) {
        this.refreshToken = value;
        await this.onRefresh(value);
      }
    }
    return response;
  }

  private async fetch(request: Request): Promise<Response> {
    const again = request.clone();
    const response = await this.send(request);
    const path = new URL(request.url).pathname;
    if (response.status !== 401 || path.startsWith("/v1/auth/") || !this.refreshToken) {
      return response;
    }
    if (!(await this.refresh())) return response;
    return this.send(again);
  }

  /** Refreshes the access token, once for concurrent callers; false when the session ended. */
  refresh(): Promise<boolean> {
    this.refreshing ??= (async () => {
      try {
        const result = await this.send(
          new Request(`${this.origin}/v1/auth/refresh`, { method: "POST" }),
        );
        if (!result.ok) {
          this.access = "";
          return false;
        }
        return true;
      } finally {
        this.refreshing = undefined;
      }
    })();
    return this.refreshing;
  }
}
