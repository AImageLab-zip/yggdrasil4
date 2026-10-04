/** The setup wizard's steps, in order (spec §11). Kept apart so the router imports only this. */
export const STEPS = [
  "basics",
  "keys",
  "structure",
  "modalities",
  "tasks",
  "processors",
  "members",
  "guides",
  "review",
] as const;

export type StepId = (typeof STEPS)[number];

export function isStep(value: unknown): value is StepId {
  return typeof value === "string" && (STEPS as readonly string[]).includes(value);
}

/** Steps that later versions of the wizard fill in; their parts come from templates until then. */
export const PLACEHOLDER_STEPS: ReadonlySet<StepId> = new Set([
  "structure",
  "modalities",
  "tasks",
  "processors",
  "guides",
]);
