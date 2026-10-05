/**
 * Processor descriptors and keys as an admin hands them to the app (spec §10): the descriptor's
 * exact bytes (the registration record commits to their SHA-256, which the processor checks
 * against the file it runs with), the operator's public keys (`ygg-processor public-keys`), and
 * the manifest entry that enables the processor, checked as the server checks it.
 */
import type {
  ManifestProcessor,
  ProcessorDescriptor,
  ProcessorOutputBinding,
} from "@yggdrasil/specs";
import { validate } from "@yggdrasil/specs";

const DESCRIPTOR = "urn:ygg:schema:processor:descriptor:1";
const LOCAL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const KEY = /^[A-Za-z0-9+/]{43}=$/;

export interface ParsedDescriptor {
  readonly descriptor: ProcessorDescriptor;
  /** The exact bytes, which the registration hashes. */
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly sha256: Uint8Array<ArrayBuffer>;
}

/** Why a descriptor or a key file was refused. */
export type InputProblem =
  | { readonly code: "not-json" }
  | { readonly code: "invalid"; readonly pointer: string; readonly detail: string }
  | { readonly code: "keys" };

export async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

/** A descriptor file's bytes, parsed and validated against its schema. */
export async function parseDescriptor(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<ParsedDescriptor | InputProblem> {
  let document: unknown;
  try {
    document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { code: "not-json" };
  }
  const result = validate(DESCRIPTOR, document);
  if (!result.ok) {
    const [first] = result.errors;
    return {
      code: "invalid",
      pointer: first?.instancePath || "/",
      detail: first?.message ?? "",
    };
  }
  return { descriptor: result.value, bytes, sha256: await sha256(bytes) };
}

export interface PublicKeys {
  /** Base64, as the registration request takes them. */
  readonly x25519: string;
  readonly ed25519: string;
}

/** The operator's public keys: the JSON `ygg-processor public-keys` prints. */
export function parsePublicKeys(text: string): PublicKeys | InputProblem {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return { code: "not-json" };
  }
  if (typeof document !== "object" || document === null) return { code: "keys" };
  const { x25519, ed25519 } = document as Record<string, unknown>;
  if (typeof x25519 !== "string" || typeof ed25519 !== "string") return { code: "keys" };
  if (!KEY.test(x25519) || !KEY.test(ed25519) || x25519 === ed25519) return { code: "keys" };
  return { x25519, ed25519 };
}

export function isProblem<T extends object>(value: T | InputProblem): value is InputProblem {
  return "code" in value;
}

/** A manifest entry ID for a descriptor: the last segment of its ID. */
export function entryIdOf(descriptor: ProcessorDescriptor, taken: Iterable<string>): string {
  const base = (descriptor.id.split(".").at(-1) ?? "processor").slice(0, 60);
  const id = LOCAL_ID.test(base) ? base : "processor";
  const used = new Set(taken);
  if (!used.has(id)) return id;
  let n = 2;
  while (used.has(`${id}-${n}`)) n++;
  return `${id}-${n}`;
}

/** What a manifest's tasks look like to an entry: ID and type. */
export interface TaskRef {
  readonly id: string;
  readonly type: string;
}

/** Why the server would refuse to register `descriptor` for `entry` (registration.py). */
export type EntryProblem =
  | { readonly code: "not-in-manifest" }
  | { readonly code: "access-mismatch" }
  | { readonly code: "unsupported-trigger" }
  | { readonly code: "invalid-binding"; readonly output: string; readonly task: string };

export function entryProblems(
  descriptor: ProcessorDescriptor,
  entry: ManifestProcessor | undefined,
  tasks: readonly TaskRef[],
): EntryProblem[] {
  if (!entry) return [{ code: "not-in-manifest" }];
  const problems: EntryProblem[] = [];
  if (entry.access !== descriptor.access) problems.push({ code: "access-mismatch" });
  if (!descriptor.triggers.includes(entry.trigger)) problems.push({ code: "unsupported-trigger" });
  const types = new Map(tasks.map((task) => [task.id, task.type]));
  for (const binding of entry.outputs ?? []) {
    const output = descriptor.outputs.find((o) => o.id === binding.output);
    if (!output || types.get(binding.task) !== output.type) {
      problems.push({ code: "invalid-binding", output: binding.output, task: binding.task });
    }
  }
  return problems;
}

/** Tasks a descriptor output may be bound to: those of its type. */
export function bindable(
  output: ProcessorDescriptor["outputs"][number],
  tasks: readonly TaskRef[],
): TaskRef[] {
  return tasks.filter((task) => task.type === output.type);
}

/**
 * A new entry for `descriptor`: its access, the first trigger it supports, and each output bound
 * to the only task of its type (outputs with several or no candidates are left unbound).
 */
export function newEntry(
  descriptor: ProcessorDescriptor,
  id: string,
  tasks: readonly TaskRef[],
): ManifestProcessor {
  const outputs: ProcessorOutputBinding[] = [];
  for (const output of descriptor.outputs) {
    const [only, ...others] = bindable(output, tasks);
    if (only && others.length === 0) outputs.push({ output: output.id, task: only.id });
  }
  const trigger = descriptor.triggers.includes("manual") ? "manual" : "on-upload";
  const [first, ...rest] = outputs;
  return { id, trigger, access: descriptor.access, ...(first && { outputs: [first, ...rest] }) };
}
