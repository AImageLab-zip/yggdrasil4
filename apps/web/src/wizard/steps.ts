/** The setup wizard's steps, in order (spec §11). Kept apart so the router imports only this. */
export const STEPS = [
  "basics",
  "keys",
  "structure",
  "modalities",
  "tasks",
  "processors",
  "guides",
  "members",
  "review",
] as const;

export type StepId = (typeof STEPS)[number];

export function isStep(value: unknown): value is StepId {
  return typeof value === "string" && (STEPS as readonly string[]).includes(value);
}

/**
 * A new project's four parts, each a few of the steps: who can read it, the data, the work on
 * it, and publishing. Settings lists the steps themselves.
 */
export const STEP_GROUPS = [
  { id: "protection", steps: ["basics", "keys"] },
  { id: "data", steps: ["structure", "modalities"] },
  { id: "work", steps: ["tasks", "processors", "guides"] },
  { id: "publish", steps: ["members", "review"] },
] as const satisfies readonly { id: string; steps: readonly StepId[] }[];

export type StepGroupId = (typeof STEP_GROUPS)[number]["id"];

/** The index in `STEP_GROUPS` of the part a step belongs to. */
export function groupIndexOf(step: StepId): number {
  return STEP_GROUPS.findIndex((group) => (group.steps as readonly StepId[]).includes(step));
}
