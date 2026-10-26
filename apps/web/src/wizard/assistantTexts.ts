/**
 * The assistant's text purposes in the wizard (spec §11, architecture §40): draft the guidelines
 * the draft lacks, or translate its names and guidelines. This module picks the fields to write
 * (by JSON pointer), writes the message the model reads, and applies its `write_texts` answer to
 * those fields only: any other pointer, an empty text or one past the schema's length is
 * dropped. Encrypted text this app could not open is never sent nor written.
 */
import type { Message, ToolUse, Turn } from "../assistant/assistant.tsx";
import { parseManifest, serialize } from "./manifest.ts";
import { textEntries } from "./text.ts";

type Holder = Record<string, unknown>;

export type TextsKind = "guidelines" | "translate";

/** A field to write. */
export interface TextTarget {
  readonly pointer: string;
  /** What the field is, for the model: `guideline of label "Edema" in task "Tumour"`. */
  readonly about: string;
  /** The name of what it describes (guidelines), shown with the text the model wrote. */
  readonly name?: string;
  /** Its current text (translations). */
  readonly current?: string;
  /** The longest text the schema allows. */
  readonly max: number;
}

/** A text the model wrote, applied. */
export interface Written {
  readonly pointer: string;
  readonly name?: string;
  readonly current?: string;
  readonly text: string;
}

const NAME_MAX = 200;
const TEXT_MAX = 20000;

const objects = (value: unknown): Holder[] =>
  Array.isArray(value)
    ? value.filter((item): item is Holder => typeof item === "object" && item !== null)
    : [];
const object = (value: unknown): Holder | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Holder)
    : undefined;
const missing = (value: unknown) => typeof value !== "string" || value.trim() === "";
const nameOf = (holder: Holder) =>
  typeof holder.name === "string" ? holder.name : String(holder.id ?? "?");
const label = (holder: Holder) => `"${nameOf(holder)}"`;

const CHOICES: Readonly<Record<string, string>> = {
  options: "option",
  scale: "level",
  labels: "label",
};

/** The guidelines the draft lacks: per task, and per option, level and label. */
function guidelineTargets(manifest: Holder): TextTarget[] {
  const targets: TextTarget[] = [];
  const guides = object(object(manifest.guides)?.tasks);
  const structure = object(manifest.structure);
  const holders: [Holder, string, string][] = [
    ...objects(structure?.clinicalForm).map(
      (item, index) =>
        [item, `/structure/clinicalForm/${index}`, "form field"] as [Holder, string, string],
    ),
    ...objects(manifest.tasks).map(
      (item, index) => [item, `/tasks/${index}`, "task"] as [Holder, string, string],
    ),
  ];
  for (const [item, base, what] of holders) {
    if (what === "task" && typeof item.id === "string" && missing(guides?.[item.id])) {
      targets.push({
        pointer: `/guides/tasks/${item.id}`,
        about: `annotation guideline of task ${label(item)} (${String(item.type)})`,
        name: nameOf(item),
        max: TEXT_MAX,
      });
    }
    const config = object(item.config);
    for (const [list, kind] of Object.entries(CHOICES)) {
      objects(config?.[list]).forEach((choice, index) => {
        if (!missing(choice.guideline)) return;
        targets.push({
          pointer: `${base}/config/${list}/${index}/guideline`,
          about: `guideline of ${kind} ${label(choice)} in ${what} ${label(item)}`,
          name: `${nameOf(item)} › ${nameOf(choice)}`,
          max: TEXT_MAX,
        });
      });
    }
  }
  return targets;
}

/** The plaintext names and guidelines (not the ethics reference, an identifier). */
function translationTargets(manifest: Holder): TextTarget[] {
  const targets: TextTarget[] = [];
  for (const entry of textEntries(manifest)) {
    if (entry.kind === "ethics") continue;
    const value = entry.holder[entry.key];
    if (typeof value !== "string" || value.trim() === "") continue;
    targets.push({
      pointer: entry.pointer,
      about: entry.kind,
      current: value,
      max: entry.kind === "name" ? NAME_MAX : TEXT_MAX,
    });
  }
  return targets;
}

/** The fields to write in the draft `text`. */
export function textTargets(text: string, kind: TextsKind): TextTarget[] {
  const manifest = parseManifest(text);
  if (!manifest) return [];
  return kind === "guidelines" ? guidelineTargets(manifest) : translationTargets(manifest);
}

/**
 * The message the model reads. Guidelines need the draft for context; a translation needs only
 * the texts, so the rest of the draft is not sent.
 */
export function textsMessage(
  text: string,
  kind: TextsKind,
  targets: readonly TextTarget[],
): Message {
  const fields = targets
    .map((target) =>
      kind === "guidelines"
        ? `- ${target.pointer}: ${target.about}`
        : `- ${target.pointer} (${target.about}, at most ${target.max} characters): ${JSON.stringify(target.current)}`,
    )
    .join("\n");
  const body =
    kind === "guidelines"
      ? `The project's manifest draft:\n\n${text.trim()}\n\n---\n\nDraft these guidelines:\n\n${fields}`
      : `Translate these texts:\n\n${fields}`;
  return { role: "user", content: [{ type: "text", text: body }] };
}

/** The `write_texts` call of a turn, if the model made one. */
export function writeTextsCall(turn: Turn): ToolUse | undefined {
  return turn.content.find(
    (block): block is ToolUse => block.type === "tool-use" && block.name === "write_texts",
  );
}

function unescapeToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

/** Sets the member `pointer` names, creating the objects on its way (`/guides/tasks/x`). */
function setAt(root: Holder, pointer: string, value: string): boolean {
  const tokens = pointer.split("/").slice(1).map(unescapeToken);
  let here: unknown = root;
  for (const [index, token] of tokens.entries()) {
    const last = index === tokens.length - 1;
    if (Array.isArray(here)) {
      const at = Number(token);
      if (!Number.isInteger(at) || at < 0 || at >= here.length || last) return false;
      here = here[at];
      continue;
    }
    const holder = object(here);
    if (!holder) return false;
    if (last) {
      holder[token] = value;
      return true;
    }
    if (holder[token] === undefined) holder[token] = {};
    here = holder[token];
  }
  return false;
}

/**
 * The draft with the model's texts in the targeted fields, and what was written. Texts for
 * other pointers, and empty or too long ones, are left out.
 */
export function applyTexts(
  text: string,
  targets: readonly TextTarget[],
  call: ToolUse,
): { readonly text: string; readonly written: readonly Written[] } | null {
  const manifest = parseManifest(text);
  const texts = call.input?.texts;
  if (!manifest || !Array.isArray(texts)) return null;
  const byPointer = new Map(targets.map((target) => [target.pointer, target]));
  const written: Written[] = [];
  for (const entry of texts) {
    const pointer = object(entry)?.pointer;
    const value = object(entry)?.text;
    if (typeof pointer !== "string" || typeof value !== "string") continue;
    const target = byPointer.get(pointer);
    const trimmed = value.trim();
    if (!target || trimmed === "" || trimmed.length > target.max) continue;
    if (!setAt(manifest, pointer, trimmed)) continue;
    byPointer.delete(pointer);
    written.push({
      pointer,
      text: trimmed,
      ...(target.name !== undefined && { name: target.name }),
      ...(target.current !== undefined && { current: target.current }),
    });
  }
  return { text: serialize(manifest), written };
}
