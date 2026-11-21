import { defineMessage, type IntlShape } from "react-intl";
import { formatDateTime } from "../i18n/DateTime.tsx";

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"] as const;

const bytesMessage = defineMessage<{ value: string; unit: string }>({
  id: "admin.bytes",
  defaultMessage: "{value} {unit}",
});

/** Bytes in binary units (1 GiB = 2³⁰ bytes), as quotas are set. */
export function formatBytes(intl: IntlShape, bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (Math.abs(value) >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return intl.formatMessage(bytesMessage, {
    value: intl.formatNumber(value, { maximumFractionDigits: unit === 0 ? 0 : value < 10 ? 2 : 1 }),
    unit: UNITS[unit] ?? "B",
  });
}

export const GIB = 2 ** 30;

/** A date and time, or the given fallback for never. */
export function formatWhen(
  intl: IntlShape,
  value: string | null | undefined,
  never: string,
): string {
  return value ? formatDateTime(intl, value) : never;
}
