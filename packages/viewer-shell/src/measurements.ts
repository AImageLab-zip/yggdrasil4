/**
 * Measurements as text (WP-83): what the viewer writes beside a shape and the task panel lists
 * with it, from the values its body keeps (`common/v1` `Measurements`).
 */
import type { ShapeKind } from "@yggdrasil/plugin-api";
import type { Measurements, Quantity } from "@yggdrasil/specs";
import { defineMessage, type IntlShape } from "react-intl";

const UNITS: Readonly<Record<Quantity["unit"], string>> = {
  mm: "mm",
  mm2: "mm²",
  mm3: "mm³",
  px: "px",
  px2: "px²",
  deg: "°",
  HU: "HU",
  "1": "",
};

const meanSd = defineMessage<{ mean: string; sd: string }>({
  id: "measure.meanSd",
  defaultMessage: "mean {mean} ± {sd}",
});
const axes = defineMessage<{ long: string; short: string }>({
  id: "measure.axes",
  defaultMessage: "{long} × {short}",
});

/** A quantity with its unit (`42.5 mm`, `37.4°`), at most three decimals. */
export function quantityText(intl: IntlShape, quantity: Quantity): string {
  const value = intl.formatNumber(quantity.value, {
    maximumFractionDigits: Math.abs(quantity.value) >= 100 ? 1 : 2,
  });
  const unit = UNITS[quantity.unit];
  if (unit === "") return value;
  return quantity.unit === "deg" ? `${value}${unit}` : `${value} ${unit}`;
}

/**
 * The few values that say most of a shape of `kind`: a length, an angle, both axes, an area with
 * its volume, the mean and SD inside, a probe's value. Empty when it measures nothing.
 */
export function measurementText(
  intl: IntlShape,
  kind: ShapeKind,
  measurements: Measurements | undefined,
): string {
  if (!measurements) return "";
  const q = (quantity: Quantity | undefined) => (quantity ? quantityText(intl, quantity) : "");
  const parts: string[] = [];
  switch (kind) {
    case "line":
    case "polyline":
      parts.push(q(measurements.length));
      break;
    case "angle":
    case "cobb":
      parts.push(q(measurements.angle));
      break;
    case "bidirectional":
      if (measurements.longAxis && measurements.shortAxis) {
        parts.push(
          intl.formatMessage(axes, {
            long: q(measurements.longAxis),
            short: q(measurements.shortAxis),
          }),
        );
      }
      break;
    case "probe":
      parts.push(q(measurements.value));
      break;
    case "point":
      break;
    default:
      parts.push(q(measurements.volume ?? measurements.area));
      if (measurements.mean && measurements.sd) {
        parts.push(
          intl.formatMessage(meanSd, { mean: q(measurements.mean), sd: q(measurements.sd) }),
        );
      }
  }
  return parts.filter((part) => part !== "").join(" · ");
}
