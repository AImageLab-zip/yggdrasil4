/**
 * A signed-in API session for the seed script: the typed openapi-fetch client of the web app,
 * sending the web app's `Origin` and the session's access cookie, with codes read from Mailpit.
 */
import createClient, { type Client } from "openapi-fetch";
import type { components, paths } from "../../apps/web/src/api/schema.d.ts";

export type Schemas = components["schemas"];
export type Api = Client<paths>;

const MAILPIT_API = process.env.YGG_MAILPIT_API ?? "http://127.0.0.1:8025/api/v1";

/** Unwraps an openapi-fetch result, failing loudly with the problem the API returned. */
export function ok<T>(result: { data?: T; error?: unknown; response: Response }, what: string): T {
  if (result.error !== undefined || result.data === undefined) {
    const detail = result.error ? JSON.stringify(result.error) : "no body";
    throw new Error(`${what}: ${result.response.status} ${detail}`);
  }
  return result.data;
}

export class Session {
  readonly api: Api;
  private cookie = "";

  constructor(baseUrl: string, webOrigin: string) {
    this.api = createClient<paths>({ baseUrl });
    this.api.use({
      onRequest: ({ request }) => {
        request.headers.set("origin", webOrigin);
        if (this.cookie) request.headers.set("cookie", this.cookie);
        return request;
      },
      onResponse: ({ response }) => {
        for (const header of response.headers.getSetCookie()) {
          const pair = header.split(";", 1)[0] ?? "";
          if (pair.startsWith("__Host-ygg_access=")) this.cookie = pair;
        }
        return response;
      },
    });
  }

  /** Signs in with an email code delivered to Mailpit. Returns the account. */
  async signIn(email: string): Promise<Schemas["Me"]> {
    const asked = new Date(Date.now() - 1000);
    const requested = await this.api.POST("/v1/auth/otp", {
      body: { email, purpose: "sign-in" },
    });
    if (requested.response.status !== 202) {
      throw new Error(`requesting a code for ${email}: ${requested.response.status}`);
    }
    const code = await readCode(email, asked);
    const verified = ok(
      await this.api.POST("/v1/auth/otp/verify", { body: { email, purpose: "sign-in", code } }),
      `signing in ${email}`,
    );
    if (verified.purpose !== "sign-in") throw new Error("unexpected verification purpose");
    return verified.user;
  }
}

interface MailpitSearch {
  messages: { ID: string; Created: string }[];
}

/** The newest code sent to `email` after `after`, polling Mailpit for up to 30 s. */
async function readCode(email: string, after: Date): Promise<string> {
  const query = new URLSearchParams({ query: `to:"${email}"` });
  for (let attempt = 0; attempt < 60; attempt++) {
    const found = (await (await fetch(`${MAILPIT_API}/search?${query}`)).json()) as MailpitSearch;
    const newest = found.messages.find((m) => new Date(m.Created) >= after);
    if (newest) {
      const message = (await (await fetch(`${MAILPIT_API}/message/${newest.ID}`)).json()) as {
        Text: string;
      };
      const code = /\b(\d{8})\b/.exec(message.Text)?.[1];
      if (code) return code;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`no sign-in code for ${email} reached Mailpit`);
}

export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export function fromBase64(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "base64"));
}
