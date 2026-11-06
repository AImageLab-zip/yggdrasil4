/**
 * The odontogram's data and rules, as pure functions over plain values: the body and config
 * checks (no schema compiles at runtime: the app's CSP forbids `eval`), the config-dependent
 * checks, show-if values, the references, consensus, agreement, pairwise comparison and extent.
 * `type.ts` assembles them into the annotation type; the tests call them directly.
 */
import type {
  AgreementCategory,
  ExtentPart,
  GuidelineExample,
  LabelOverlap,
  NumberKeys,
  PayloadProblem,
} from "@yggdrasil/plugin-api";
import type { Name, Text } from "@yggdrasil/specs";
import {
  DENTITIONS,
  type Dentition,
  inChartOrder,
  isDeciduous,
  isTooth,
  type Tooth,
  teethOf,
} from "../teeth.ts";

/** What a reader records of one tooth. */
export type ToothStatus =
  | "present"
  | "missing"
  | "implant"
  | "crown"
  | "root-remnant"
  | "impacted"
  | "deciduous";

export const STATUSES: readonly ToothStatus[] = [
  "present",
  "missing",
  "implant",
  "crown",
  "root-remnant",
  "impacted",
  "deciduous",
];

/** The English names a new config gives its statuses (the guidelines' cards show them). */
export const STATUS_NAMES: Readonly<Record<ToothStatus, string>> = {
  present: "Present",
  missing: "Missing",
  implant: "Implant",
  crown: "Crown",
  "root-remnant": "Root remnant",
  impacted: "Impacted",
  deciduous: "Retained deciduous",
};

const isStatus = (value: unknown): value is ToothStatus => STATUSES.includes(value as ToothStatus);

/**
 * A reader's chart: the status of each tooth they charted, by FDI number. Only charted teeth are
 * present (a sparse map): a tooth left out was not assessed, which is not the same as present.
 * An empty chart is no answer, so the control reports `undefined` instead.
 */
export interface OdontogramBody {
  readonly teeth: Readonly<Record<Tooth, ToothStatus>>;
}

/** A status a task allows, with its guideline and example images (`itemGuidelines("statuses")`). */
export interface StatusItem {
  readonly id: ToothStatus;
  readonly name: Name;
  readonly guideline?: Text;
  readonly examples?: readonly GuidelineExample[];
}

/** A task's settings: which teeth the chart shows and which statuses readers may record. */
export interface OdontogramConfig {
  readonly dentition: Dentition;
  readonly statuses: readonly StatusItem[];
}

export const statusItem = (id: ToothStatus): StatusItem => ({ id, name: STATUS_NAMES[id] });

export const DEFAULT_CONFIG: OdontogramConfig = {
  dentition: "permanent",
  statuses: STATUSES.map(statusItem),
};

const isObject = (data: unknown): data is Record<string, unknown> =>
  typeof data === "object" && data !== null && !Array.isArray(data);

const extra = (data: Record<string, unknown>, allowed: readonly string[], at = "") =>
  Object.keys(data)
    .filter((key) => !allowed.includes(key))
    .map((key) => ({ pointer: `${at}/${key}`, code: "additionalProperties" }));

/** A `Name` or `Text` of the common schema: plaintext, or an encrypted text object. */
const isNameLike = (value: unknown): boolean =>
  (typeof value === "string" && value.length > 0 && value.length <= 2000) || isObject(value);

/** Problems of a body, as its JSON Schema would find them. */
export function bodyProblems(data: unknown): PayloadProblem[] {
  if (!isObject(data)) return [{ pointer: "", code: "type", detail: "not an object" }];
  const problems: PayloadProblem[] = extra(data, ["teeth"]);
  const { teeth } = data;
  if (!isObject(teeth)) {
    problems.push({ pointer: "/teeth", code: "type", detail: "an object of FDI numbers" });
    return problems;
  }
  const entries = Object.entries(teeth);
  if (entries.length === 0) {
    problems.push({ pointer: "/teeth", code: "minProperties", detail: "at least one tooth" });
  }
  for (const [tooth, status] of entries) {
    if (!isTooth(tooth)) {
      problems.push({ pointer: `/teeth/${tooth}`, code: "propertyNames", detail: "not FDI" });
    } else if (!isStatus(status)) {
      problems.push({ pointer: `/teeth/${tooth}`, code: "enum", detail: "unknown status" });
    }
  }
  return problems;
}

/** Problems of a task config. */
export function configProblems(data: unknown): PayloadProblem[] {
  if (!isObject(data)) return [{ pointer: "", code: "type", detail: "not an object" }];
  const problems: PayloadProblem[] = extra(data, ["dentition", "statuses"]);
  if (!DENTITIONS.includes(data.dentition as Dentition)) {
    problems.push({ pointer: "/dentition", code: "enum", detail: "permanent, deciduous, mixed" });
  }
  const { statuses } = data;
  if (!Array.isArray(statuses) || statuses.length === 0) {
    problems.push({ pointer: "/statuses", code: "minItems", detail: "at least one status" });
    return problems;
  }
  const seen = new Set<unknown>();
  statuses.forEach((item: unknown, index) => {
    const at = `/statuses/${index}`;
    if (!isObject(item)) {
      problems.push({ pointer: at, code: "type" });
      return;
    }
    problems.push(...extra(item, ["id", "name", "guideline", "examples"], at));
    if (!isStatus(item.id)) problems.push({ pointer: `${at}/id`, code: "enum" });
    if (seen.has(item.id)) problems.push({ pointer: `${at}/id`, code: "uniqueItems" });
    seen.add(item.id);
    if (!isNameLike(item.name)) problems.push({ pointer: `${at}/name`, code: "name" });
    if (item.guideline !== undefined && !isNameLike(item.guideline)) {
      problems.push({ pointer: `${at}/guideline`, code: "text" });
    }
    if (item.examples !== undefined) {
      const examples = item.examples;
      const valid =
        Array.isArray(examples) &&
        examples.length >= 1 &&
        examples.length <= 4 &&
        examples.every(
          (example: unknown) =>
            isObject(example) &&
            typeof example.asset === "string" &&
            Object.keys(example).length === 1,
        );
      if (!valid) problems.push({ pointer: `${at}/examples`, code: "examples" });
    }
  });
  return problems;
}

/**
 * Checks that need the task's config (payload rule 1): a tooth the chart does not show, a status
 * the task does not allow, an implant at a deciduous tooth's number (implants replace permanent
 * teeth), and a retained deciduous status at a permanent tooth's number.
 */
export function validate(body: OdontogramBody, config: OdontogramConfig): PayloadProblem[] {
  const shown = new Set(teethOf(config.dentition));
  const allowed = new Set(config.statuses.map((status) => status.id));
  const problems: PayloadProblem[] = [];
  for (const [tooth, status] of Object.entries(body.teeth)) {
    const pointer = `/teeth/${tooth}`;
    if (!shown.has(tooth)) problems.push({ pointer, code: "tooth-not-in-dentition" });
    if (!allowed.has(status)) problems.push({ pointer, code: "status-not-allowed" });
    if (status === "implant" && isDeciduous(tooth)) {
      problems.push({ pointer, code: "implant-on-deciduous" });
    }
    if (status === "deciduous" && !isDeciduous(tooth)) {
      problems.push({ pointer, code: "retained-deciduous-on-permanent" });
    }
  }
  return problems;
}

/** Whether `status` may be recorded on `tooth` at all (the control offers no other). */
export function fits(tooth: Tooth, status: ToothStatus): boolean {
  if (status === "implant") return !isDeciduous(tooth);
  if (status === "deciduous") return isDeciduous(tooth);
  return true;
}

/**
 * The value show-if conditions compare: the statuses the chart holds, so that a follow-up task
 * shows "if any implant" with `{"op": "in", "ref": "chart", "values": ["implant"]}`.
 */
export function conditionValue(body: OdontogramBody): readonly string[] {
  return STATUSES.filter((status) => Object.values(body.teeth).includes(status));
}

/** A body with `tooth` set to `status`, or left out (`undefined`); `undefined` when empty. */
export function withTooth(
  body: OdontogramBody | undefined,
  tooth: Tooth,
  status: ToothStatus | undefined,
): OdontogramBody | undefined {
  const teeth: Record<Tooth, ToothStatus> = { ...body?.teeth };
  if (status === undefined) delete teeth[tooth];
  else teeth[tooth] = status;
  return Object.keys(teeth).length > 0 ? { teeth } : undefined;
}

/** The chart with every shown tooth not yet charted set to `status` where it fits. */
export function fillUncharted(
  body: OdontogramBody | undefined,
  config: OdontogramConfig,
  status: ToothStatus,
): OdontogramBody | undefined {
  const teeth: Record<Tooth, ToothStatus> = { ...body?.teeth };
  for (const tooth of teethOf(config.dentition)) {
    if (teeth[tooth] === undefined && fits(tooth, status)) teeth[tooth] = status;
  }
  return Object.keys(teeth).length > 0 ? { teeth } : undefined;
}

/**
 * The IDs of a config that bodies name (manifest rule 6): its statuses and the teeth its
 * dentition shows. Removing a status, or changing the dentition, then makes the wizard count the
 * charts that use what goes away before it publishes.
 */
export const references = {
  defined: (config: OdontogramConfig): string[] => [
    ...config.statuses.map((status) => status.id),
    ...teethOf(config.dentition),
  ],
  used: (body: OdontogramBody): string[] => [
    ...conditionValue(body),
    ...inChartOrder(Object.keys(body.teeth)),
  ],
  rename: (body: OdontogramBody, map: ReadonlyMap<string, string>): OdontogramBody => {
    const teeth: Record<string, string> = {};
    for (const [tooth, status] of Object.entries(body.teeth)) {
      teeth[map.get(tooth) ?? tooth] = map.get(status) ?? status;
    }
    // The host validates the result against the new config and archives what does not fit.
    return { teeth: teeth as Record<Tooth, ToothStatus> };
  },
};

/** Digits 1–9 and 0 pick a status: the panel's shortcut marks every uncharted tooth with it. */
export const numberKeys: NumberKeys<OdontogramBody, OdontogramConfig> = {
  count: (config) => Math.min(config.statuses.length, 10),
  /**
   * On the task panel: the status of the key for the tooth the reader last chose in the chart
   * (plugin API 1.10.0: `context.item`), when it is one of the dentition's and may take that
   * status; with no tooth chosen, for every uncharted tooth ("Mark the uncharted teeth").
   */
  pick: (config, value, index, context) => {
    const status = config.statuses[index]?.id;
    if (status === undefined) return value;
    const tooth = context?.item;
    if (tooth === undefined || !teethOf(config.dentition).includes(tooth)) {
      return fillUncharted(value, config, status);
    }
    return fits(tooth, status) ? withTooth(value, tooth, status) : value;
  },
};

/**
 * The consensus of readers' charts by majority vote, tooth by tooth: each tooth any reader
 * charted takes the status most readers gave it, a reader who left it out voting "not charted";
 * a tie leaves the tooth out. No tooth with a majority: no consensus.
 */
export function consensus(
  bodies: readonly OdontogramBody[],
  rule: string,
): OdontogramBody | undefined {
  if (rule !== "majority-vote" || bodies.length === 0) return undefined;
  const teeth = new Set(bodies.flatMap((body) => Object.keys(body.teeth)));
  const result: Record<Tooth, ToothStatus> = {};
  for (const tooth of inChartOrder(teeth)) {
    const votes = new Map<ToothStatus | "none", number>();
    for (const body of bodies) {
      const vote = body.teeth[tooth] ?? "none";
      votes.set(vote, (votes.get(vote) ?? 0) + 1);
    }
    const ranked = [...votes].sort((a, b) => b[1] - a[1]);
    const [first, second] = ranked;
    if (!first || (second && second[1] === first[1]) || first[0] === "none") continue;
    result[tooth] = first[0];
  }
  return Object.keys(result).length > 0 ? { teeth: result } : undefined;
}

/**
 * Inter-reader agreement. The API's scales compare one value per answer, so a chart is a `set`:
 * of "tooth:status" pairs, which the statistics page compares pair by pair as yes or no (a kappa
 * per tooth and status, and over all of them).
 */
export const agreement = {
  scale: "set" as const,
  value: (body: OdontogramBody): string[] =>
    inChartOrder(Object.keys(body.teeth)).map((tooth) => `${tooth}:${body.teeth[tooth]}`),
  categories: (config: OdontogramConfig): AgreementCategory[] =>
    teethOf(config.dentition).flatMap((tooth) =>
      config.statuses
        .filter((status) => fits(tooth, status.id))
        .map((status) => ({
          id: `${tooth}:${status.id}`,
          name: `${tooth} ${STATUS_NAMES[status.id]}`,
        })),
    ),
};

/** How many teeth have each status (the statistics page sums them per status: "missing", …). */
export function extentOf(body: OdontogramBody): ExtentPart[] {
  const counts = new Map<ToothStatus, number>();
  for (const status of Object.values(body.teeth)) counts.set(status, (counts.get(status) ?? 0) + 1);
  return STATUSES.filter((status) => counts.has(status)).map((status) => ({
    label: status,
    value: counts.get(status) ?? 0,
    unit: "1",
  }));
}

/**
 * Two readers' charts compared by overlap, per status: the teeth each gave it and those both
 * did. Dice per status follows, and the teeth where they differ are those counted by one only.
 */
export function overlaps(a: OdontogramBody, b: OdontogramBody): LabelOverlap[] {
  return STATUSES.flatMap((status) => {
    const inA = Object.keys(a.teeth).filter((tooth) => a.teeth[tooth] === status);
    const inB = new Set(Object.keys(b.teeth).filter((tooth) => b.teeth[tooth] === status));
    if (inA.length === 0 && inB.size === 0) return [];
    const both = inA.filter((tooth) => inB.has(tooth)).length;
    return [{ label: status, a: inA.length, b: inB.size, both }];
  });
}

/** The teeth two readers charted differently (or one charted and the other did not), in order. */
export function differingTeeth(a: OdontogramBody, b: OdontogramBody): Tooth[] {
  const teeth = new Set([...Object.keys(a.teeth), ...Object.keys(b.teeth)]);
  return inChartOrder([...teeth].filter((tooth) => a.teeth[tooth] !== b.teeth[tooth]));
}
