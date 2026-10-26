/**
 * Encrypted manifest text (specs/README.md, "Encrypted manifest text"; `docs/architecture.md` §3).
 * With the project's switch on, publishing replaces every name and guideline of the manifest with
 * an `EncryptedText` under the current epoch (small-object type `manifest-text`, one UUIDv7 per
 * field); members' apps open them again for display. The switch is inferred from a published
 * manifest: any encrypted field means on.
 */
import { queryOptions } from "@tanstack/react-query";
import { uuidv7 } from "@yggdrasil/crypto";
import { fromBase64, KEYED, keyWorker, toBase64 } from "../crypto/keys.ts";
import { asText, projectKeysQuery } from "../projects/data.ts";
import { parseManifest, serialize } from "./manifest.ts";

const TYPE = "manifest-text";

interface Encrypted {
  enc: string;
  id: string;
  epoch: number;
}

type Holder = Record<string, unknown>;

function isEncrypted(value: unknown): value is Encrypted {
  if (typeof value !== "object" || value === null) return false;
  const keys = Object.keys(value).sort();
  return keys.length === 3 && keys[0] === "enc" && keys[1] === "epoch" && keys[2] === "id";
}

const objects = (value: unknown): Holder[] =>
  Array.isArray(value)
    ? value.filter((item): item is Holder => typeof item === "object" && item !== null)
    : [];

const object = (value: unknown): Holder | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Holder)
    : undefined;

/** A `Name` or `Text` field of the manifest: its holder, member and JSON pointer. */
export interface TextEntry {
  readonly holder: Holder;
  readonly key: string;
  readonly pointer: string;
  /** What the field is. */
  readonly kind: "name" | "guideline" | "intro" | "ethics";
}

const escapeToken = (token: string | number) =>
  String(token).replace(/~/g, "~0").replace(/\//g, "~1");
const indexed = (value: unknown, base: string): [Holder, string][] =>
  Array.isArray(value)
    ? value.flatMap((item, index) =>
        typeof item === "object" && item !== null ? [[item as Holder, `${base}/${index}`]] : [],
      )
    : [];

/** Where the manifest's `Name` and `Text` fields are, with their JSON pointers. */
export function* textEntries(manifest: Holder): Generator<TextEntry> {
  const at = (holder: Holder, base: string, key: string, kind: TextEntry["kind"]): TextEntry => ({
    holder,
    key,
    pointer: `${base}/${escapeToken(key)}`,
    kind,
  });
  const settings = object(manifest.settings);
  if (settings) yield at(settings, "/settings", "ethicsReference", "ethics");
  for (const [entry, base] of indexed(manifest.modalities, "/modalities")) {
    yield at(entry, base, "name", "name");
    for (const [sequence, path] of indexed(entry.sequences, `${base}/sequences`))
      yield at(sequence, path, "name", "name");
  }
  const structure = object(manifest.structure);
  for (const [timepoint, base] of indexed(structure?.timepoints, "/structure/timepoints"))
    yield at(timepoint, base, "name", "name");
  for (const [item, base] of [
    ...indexed(structure?.clinicalForm, "/structure/clinicalForm"),
    ...indexed(manifest.tasks, "/tasks"),
  ]) {
    yield at(item, base, "name", "name");
    const config = object(item.config);
    // Options, ordinal levels and labels of the built-in types.
    for (const list of ["options", "scale", "labels"]) {
      for (const [choice, path] of indexed(config?.[list], `${base}/config/${list}`)) {
        yield at(choice, path, "name", "name");
        yield at(choice, path, "guideline", "guideline");
      }
    }
  }
  for (const [processor, base] of indexed(manifest.processors, "/processors"))
    yield at(processor, base, "name", "name");
  const guides = object(manifest.guides);
  if (guides) {
    yield at(guides, "/guides", "intro", "intro");
    const tasks = object(guides.tasks);
    for (const key of Object.keys(tasks ?? {}))
      if (tasks) yield at(tasks, "/guides/tasks", key, "guideline");
  }
}

/** Where the manifest's `Name` and `Text` fields are: each holder object and member name. */
function* textFields(manifest: Holder): Generator<[Holder, string]> {
  for (const { holder, key } of textEntries(manifest)) yield [holder, key];
}

/**
 * The fields an export worker may be given opened (`specs/export/native-v1.md` §1): the
 * names of the clinical form's fields and of the given tasks, with their options, levels and
 * labels, and their guidelines when `guidelines`.
 */
function* exportTextFields(
  manifest: Holder,
  tasks: ReadonlySet<string>,
  guidelines: boolean,
): Generator<[Holder, string]> {
  const structure = object(manifest.structure);
  const items = [
    ...objects(structure?.clinicalForm),
    ...objects(manifest.tasks).filter((task) => tasks.has(String(task.id))),
  ];
  for (const item of items) {
    yield [item, "name"];
    const config = object(item.config);
    for (const list of ["options", "scale", "labels"]) {
      for (const choice of objects(config?.[list])) {
        yield [choice, "name"];
        if (guidelines) yield [choice, "guideline"];
      }
    }
  }
}

/**
 * The encrypted texts of a published manifest that this app opened, by `EncryptedText` ID, for an
 * export's parameters (`texts`): `raw` is the manifest as published, `opened` the same manifest
 * with its texts opened. Texts that stayed encrypted are left out (the worker shows the ID).
 */
export function exportTexts(
  raw: string,
  opened: unknown,
  tasks: ReadonlySet<string>,
  guidelines: boolean,
): Record<string, string> {
  const sealed = parseManifest(raw);
  const plain = object(opened);
  if (!sealed || !plain) return {};
  const out: Record<string, string> = {};
  const left = [...exportTextFields(sealed, tasks, guidelines)];
  const right = [...exportTextFields(plain, tasks, guidelines)];
  if (left.length !== right.length) return out;
  left.forEach(([holder, key], n) => {
    const value = holder[key];
    const [openedHolder, openedKey] = right[n] ?? [{}, key];
    const text = openedHolder[openedKey];
    if (isEncrypted(value) && typeof text === "string" && text.length > 0) out[value.id] = text;
  });
  return out;
}

/** Whether any name or guideline of the manifest text is encrypted. */
export function hasEncryptedText(text: string): boolean {
  const manifest = parseManifest(text);
  if (!manifest) return false;
  for (const [holder, key] of textFields(manifest)) if (isEncrypted(holder[key])) return true;
  return false;
}

/**
 * The manifest with each name and guideline replaced by `map(value)`, in canonical form. `map`
 * returns the value unchanged for fields it leaves alone.
 */
export async function mapManifestText(
  text: string,
  map: (value: unknown) => Promise<unknown>,
): Promise<string> {
  const manifest = parseManifest(text) ?? {};
  for (const [holder, key] of [...textFields(manifest)]) {
    if (key in holder) holder[key] = await map(holder[key]);
  }
  return serialize(manifest);
}

/**
 * The manifest with every plaintext name and guideline encrypted under the project's current
 * epoch. Text already encrypted stays as it is.
 */
export function sealManifestText(projectId: string, text: string): Promise<string> {
  const worker = keyWorker();
  return mapManifestText(text, async (value) => {
    if (typeof value !== "string") return value;
    const id = uuidv7();
    const sealed = await worker.sealSmall(
      projectId,
      { context: { type: TYPE }, objectId: id },
      new TextEncoder().encode(value),
    );
    return { enc: toBase64(sealed.sealed), id, epoch: sealed.epoch } satisfies Encrypted;
  });
}

/** A published manifest as members read it: names and guidelines decrypted where possible. */
export interface OpenedManifest {
  /** The manifest text, with every text this app could open in plaintext. */
  readonly text: string;
  /** Whether the published manifest encrypts its text (the project's switch). */
  readonly encrypted: boolean;
}

/** Opens the encrypted text of a published manifest; text it cannot open stays encrypted. */
export const openedManifestQuery = (projectId: string, version: number, text: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "manifest-text", version],
    queryFn: async ({ client }): Promise<OpenedManifest> => {
      if (!hasEncryptedText(text)) return { text, encrypted: false };
      await client.ensureQueryData(projectKeysQuery(projectId));
      const worker = keyWorker();
      const opened = await mapManifestText(text, async (value) => {
        if (!isEncrypted(value)) return value;
        try {
          const bytes = await worker.openSmall(
            projectId,
            value.epoch,
            { context: { type: TYPE }, objectId: value.id },
            fromBase64(value.enc),
          );
          return asText(bytes) ?? value;
        } catch {
          // Without the key of that epoch the text keeps its placeholder.
          return value;
        }
      });
      return { text: opened, encrypted: true };
    },
    staleTime: Number.POSITIVE_INFINITY,
  });
