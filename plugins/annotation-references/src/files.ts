/** File names, media types and sizes of attachments (`ygg.attachment.file@1`). */

/** The body schema's media type pattern. */
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

/** A file's media type as the body records it: the browser's, else `application/octet-stream`. */
export function mediaTypeOf(file: { readonly type: string }): string {
  const type = file.type.toLowerCase().split(";")[0]?.trim() ?? "";
  return MEDIA_TYPE.test(type) && type.length <= 127 ? type : "application/octet-stream";
}

/** Whether `mediaType` is among `accepted` (`type/subtype` or `type/*`); any when absent. */
export function mediaTypeAccepted(mediaType: string, accepted: readonly string[] | undefined) {
  if (!accepted) return true;
  const [type] = mediaType.split("/");
  return accepted.some((entry) => entry === mediaType || entry === `${type}/*`);
}

/** A file name as the body records it: no folders or control characters, at most 255. */
export function safeFileName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are removed.
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return [...(clean || "file")].slice(0, 255).join("");
}

const UNITS = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;

/** A byte count in the largest unit it reaches (powers of 1000), for `Intl.NumberFormat`. */
export function sizeParts(bytes: number): { value: number; unit: (typeof UNITS)[number] } {
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return { value, unit: UNITS[unit] ?? "byte" };
}
