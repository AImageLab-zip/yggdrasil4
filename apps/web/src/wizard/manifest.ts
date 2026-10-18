/**
 * The wizard's manifest draft: exact JSON text, checked per step.
 *
 * The draft is text, not an object, so that an imported manifest is published, and exported
 * again, byte for byte. Steps edit it through `editManifest`, which writes the canonical form
 * (two-space indent, members in schema order, a final newline).
 *
 * Checks: JSON, the manifest schema (`@yggdrasil/specs` standalone validators), then the client
 * manifest rules (`manifestRuleProblems`: rules 1, 2, 4, 5 and 7; `pluginRuleProblems` with the
 * built-in plugins: rule 3). The server checks them again, with rule 6 (orphans), when the
 * manifest is published. A task or form field the published version already had keeps a built-in
 * type withdrawn since (`withdrawnTask`); a new one of that type is refused.
 */
import { keepsWithdrawnType, pluginRuleProblems } from "@yggdrasil/plugin-api";
import {
  type Manifest,
  type ManifestRuleContext,
  manifestRuleProblems,
  validate,
} from "@yggdrasil/specs";
import { registry } from "../plugins.ts";
import type { StepId } from "./steps.ts";

export interface DraftProblem {
  /** JSON pointer into the manifest; empty for the whole document. */
  readonly pointer: string;
  /** `json`, a JSON Schema keyword, or a manifest rule code. */
  readonly code: string;
  /**
   * `server`: found by the server when publishing (rules 3 and 6 included); `uses`: removals in
   * use (options, levels, labels, form fields), counted before publishing (rule 6).
   */
  readonly source: "json" | "schema" | "rule" | "server" | "uses";
  /** English detail from the validator, for logs and tests; the UI words problems itself. */
  readonly detail: string;
  /** For schema problems: the keyword's limit (`minItems`, `maximum`, …) and the member it names. */
  readonly limit?: number;
  readonly member?: string;
  /** For `uses`: what is used, how often, and by what. */
  readonly uses?: DraftUses;
}

/**
 * A removal in use (`orphans.ts`): `holder` says whether annotations of a task or patients'
 * clinical form values use it. `items`: an option, level or label (`id`); `unknown`: a config
 * change to a task or field (`id`) whose `type` this app cannot read; `whole`: a clinical form
 * field (`id`) removed or retyped; `unreadable`: uses that could not be read.
 */
export interface DraftUses {
  readonly holder: "task" | "field";
  readonly kind: "items" | "unknown" | "whole" | "unreadable";
  readonly id?: string;
  readonly type?: string;
  readonly count: number;
}

/** Whether a problem keeps the draft from being published as it is (refusals do not). */
export const blocksPublishing = (problem: DraftProblem): boolean =>
  problem.source !== "server" && problem.source !== "uses";

/** Top-level manifest members in schema order. */
const ORDER = [
  "manifestVersion",
  "settings",
  "modalities",
  "structure",
  "tasks",
  "processors",
  "guides",
];

/** A manifest with only what the wizard knows before any step fills it in. */
export function emptyManifest(version: number): string {
  return serialize({ manifestVersion: version, modalities: [], tasks: [] });
}

/** The canonical text of `manifest`: two-space indent, top-level members in schema order. */
export function serialize(manifest: Record<string, unknown>): string {
  const ordered: Record<string, unknown> = {};
  for (const key of ORDER) if (key in manifest) ordered[key] = manifest[key];
  for (const [key, value] of Object.entries(manifest)) if (!(key in ordered)) ordered[key] = value;
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/** The parsed draft, or undefined when it is not a JSON object. */
export function parseManifest(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The draft after `edit`, in canonical form. A draft that is not an object starts empty. */
export function editManifest(
  text: string,
  edit: (manifest: Record<string, unknown>) => void,
): string {
  const manifest = parseManifest(text) ?? {};
  edit(manifest);
  return serialize(manifest);
}

/**
 * Every problem the client finds in the draft text. `previous` is the published version's text,
 * if any: its tasks and form fields keep built-in types withdrawn since (rule 3).
 */
export function checkManifest(
  text: string,
  context: ManifestRuleContext,
  previous?: string,
): DraftProblem[] {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error) {
    return [{ pointer: "", code: "json", source: "json", detail: String(error) }];
  }
  const checked = validate("urn:ygg:schema:manifest:1", document);
  if (!checked.ok) {
    // One problem per pointer, with the most telling keyword: an empty name fails `minLength`,
    // the encrypted alternative's `type` and the `anyOf` around them, and only the first says why.
    const best = new Map<string, DraftProblem>();
    for (const error of checked.errors) {
      const params = error.params as {
        missingProperty?: string;
        additionalProperty?: string;
        limit?: number;
      };
      const member = params.missingProperty ?? params.additionalProperty;
      const pointer = member === undefined ? error.instancePath : `${error.instancePath}/${member}`;
      const problem: DraftProblem = {
        pointer,
        code: error.keyword,
        source: "schema",
        detail: error.message ?? error.keyword,
        ...(typeof params.limit === "number" && { limit: params.limit }),
        ...(member !== undefined && { member }),
      };
      const kept = best.get(pointer);
      if (!kept || rank(problem.code) < rank(kept.code)) best.set(pointer, problem);
    }
    return [...best.values()];
  }
  const manifest = checked.value as Manifest;
  return [
    ...manifestRuleProblems(manifest, context),
    ...pluginRuleProblems(manifest, registry, publishedManifest(previous)),
  ].map((problem) => ({ ...problem, source: "rule" }));
}

/** The published version's text as a manifest, when it parses as one. */
function publishedManifest(text: string | undefined): Manifest | undefined {
  if (text === undefined) return undefined;
  const parsed = parseManifest(text);
  return Array.isArray(parsed?.tasks) ? (parsed as unknown as Manifest) : undefined;
}

/**
 * Whether `task` keeps a built-in type that was withdrawn (relation links, contracts 1.31.0):
 * the type is in the reserved namespace, this app has no plugin for it, and the published
 * version (`base`) had the task with that type. Such a task is grandfathered: the server accepts
 * it unchanged in type, its annotations stay as stored, and the wizard shows it read-only.
 */
export function withdrawnTask(
  task: { readonly id: string; readonly type: string },
  base: string | undefined,
): boolean {
  return (
    task.type.startsWith("ygg.") &&
    registry.annotationType(task.type) === undefined &&
    keepsWithdrawnType("tasks", task, publishedManifest(base))
  );
}

/** Schema keywords from the most to the least telling; composite ones (`anyOf`, `if`) last. */
const KEYWORDS = [
  "required",
  "additionalProperties",
  "minItems",
  "minLength",
  "pattern",
  "enum",
  "const",
  "maxLength",
  "maxItems",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "uniqueItems",
  "type",
];

function rank(keyword: string): number {
  const index = KEYWORDS.indexOf(keyword);
  return index === -1 ? KEYWORDS.length : index;
}

const STEP_OF_MEMBER: Readonly<Record<string, StepId>> = {
  settings: "basics",
  structure: "structure",
  modalities: "modalities",
  tasks: "tasks",
  processors: "processors",
  guides: "guides",
};

/** The step that edits what `pointer` points at; the review step for the rest. */
export function stepOf(pointer: string): StepId {
  const member = pointer.split("/")[1] ?? "";
  return STEP_OF_MEMBER[member.replaceAll("~1", "/").replaceAll("~0", "~")] ?? "review";
}

/** The problems at `pointer` or inside what it points at. */
export function problemsAt(problems: readonly DraftProblem[], pointer: string): DraftProblem[] {
  return problems.filter((p) => p.pointer === pointer || p.pointer.startsWith(`${pointer}/`));
}
