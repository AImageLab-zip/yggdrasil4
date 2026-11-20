/**
 * Where sign-in may send someone afterwards: a path of this app only. Refused: absolute URLs
 * (`https://host`), protocol-relative ones (`//host`, `/\host`) and control characters, which
 * browsers strip from URLs (`/\t/host` would become `//host`).
 */
export function safeRedirect(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses.
  if (/[\u0000-\u001f\u007f]/.test(value)) return undefined;
  return /^\/(?![/\\])/.test(value) ? value : undefined;
}
