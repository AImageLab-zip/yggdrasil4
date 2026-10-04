// Date shifting for the Retain Longitudinal Temporal Information with Modified Dates option: every
// date of a patient moves by the same whole number of days, so intervals and times of day stay.
// Ranges only occur in queries, never in stored instances, so they count as invalid here.

const DAY_MS = 86_400_000;

/** A random shift between 1 and 3652 days into the past. */
export function randomDateShift(): number {
  const [random = 0] = crypto.getRandomValues(new Uint32Array(1));
  return -((random % 3652) + 1);
}

/**
 * The date shift of a patient, between 1 and 3652 days into the past: derived from the
 * HMAC-SHA256 of `date-shift:` and the patient's row ID under the `deid-uid` key
 * (`importUidKey`), so every uploader of the project shifts the patient's dates alike and
 * the shift is stored nowhere. UIDs hold only digits and dots, so the message never collides with
 * a remapped UID.
 */
export async function patientDateShift(key: CryptoKey, patientId: string): Promise<number> {
  const message = new TextEncoder().encode(`date-shift:${patientId}`);
  const mac = new DataView(await crypto.subtle.sign("HMAC", key, message));
  return -((mac.getUint32(0) % 3652) + 1);
}

function shifted(year: number, month: number, day: number, days: number): string | undefined {
  const date = new Date(Date.UTC(year, month - 1, day));
  // Date.UTC rolls invalid dates over (20230230 → 20230302) and maps years 0–99 to 1900–1999.
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1) return undefined;
  if (date.getUTCDate() !== day) return undefined;
  const result = new Date(date.getTime() + days * DAY_MS);
  const y = result.getUTCFullYear();
  if (y < 1000 || y > 9999) return undefined;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${y}${pad(result.getUTCMonth() + 1)}${pad(result.getUTCDate())}`;
}

/** Shifts a DA value (`YYYYMMDD`, or the ACR-NEMA `YYYY.MM.DD`); undefined if it is invalid. */
export function shiftDA(value: string, days: number): string | undefined {
  const match = /^([0-9]{4})\.?([0-9]{2})\.?([0-9]{2})$/.exec(value.trim());
  if (!match) return undefined;
  return shifted(Number(match[1]), Number(match[2]), Number(match[3]), days);
}

/**
 * Shifts the date of a DT value (`YYYY[MM[DD[HH[MM[SS[.F]]]]]][&ZZXX]`); the time and the UTC
 * offset stay. A value with only a year or a month moves with its first day and keeps its
 * precision. Undefined if it is invalid.
 */
export function shiftDT(value: string, days: number): string | undefined {
  const match =
    /^([0-9]{4})(?:([0-9]{2})(?:([0-9]{2})([0-9]{2}(?:[0-9]{2}(?:[0-9]{2}(?:\.[0-9]{1,6})?)?)?)?)?)?([+-][0-9]{4})?$/.exec(
      value.trim(),
    );
  if (!match) return undefined;
  const [, year = "", month, day, time = "", offset = ""] = match;
  const date = shifted(Number(year), Number(month ?? "1"), Number(day ?? "1"), days);
  if (!date) return undefined;
  const precision = month === undefined ? 4 : day === undefined ? 6 : 8;
  return `${date.slice(0, precision)}${time}${offset}`;
}
