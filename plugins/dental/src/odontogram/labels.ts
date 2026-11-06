/** The messages of each status and quadrant (`../messages.ts`). */
import { type Message, messages } from "../messages.ts";
import type { Tooth } from "../teeth.ts";
import type { ToothStatus } from "./model.ts";

export const STATUS_MESSAGES: Readonly<Record<ToothStatus, Message>> = {
  present: messages.statusPresent,
  missing: messages.statusMissing,
  implant: messages.statusImplant,
  crown: messages.statusCrown,
  "root-remnant": messages.statusRootRemnant,
  impacted: messages.statusImpacted,
  deciduous: messages.statusDeciduous,
};

export const STATUS_MARKS: Readonly<Record<ToothStatus, Message>> = {
  present: messages.markPresent,
  missing: messages.markMissing,
  implant: messages.markImplant,
  crown: messages.markCrown,
  "root-remnant": messages.markRootRemnant,
  impacted: messages.markImpacted,
  deciduous: messages.markDeciduous,
};

/** A colour per status for the chart's marks, from the design system's tokens. */
export const STATUS_COLORS: Readonly<Record<ToothStatus, string>> = {
  present: "var(--ygg-ok-fg)",
  missing: "var(--ygg-error-fg)",
  implant: "var(--ygg-info-fg)",
  crown: "var(--ygg-warn-fg)",
  "root-remnant": "var(--ygg-error-fg)",
  impacted: "var(--ygg-warn-fg)",
  deciduous: "var(--ygg-fg-muted)",
};

const QUADRANTS: readonly Message[] = [
  messages.quadrant1,
  messages.quadrant2,
  messages.quadrant3,
  messages.quadrant4,
  messages.quadrant5,
  messages.quadrant6,
  messages.quadrant7,
  messages.quadrant8,
];

/** The quadrant's name of a run of teeth of one quadrant. */
export function quadrantMessage(teeth: readonly Tooth[]): Message {
  return QUADRANTS[Number(teeth[0]?.[0] ?? 1) - 1] ?? messages.quadrant1;
}
