/**
 * A plugin package as a superadmin picks it: the package manifest
 * (`yggdrasil-plugin.json`, `urn:ygg:schema:plugin:package:1`), the plugin's ES module and the
 * files the manifest lists beside it (message catalogs and images, contracts 1.52.0), checked
 * here before anything is sent. The server checks the same again, and more (the files' types and
 * the catalogs' messages).
 */
import { type PluginPackage, validate } from "@yggdrasil/specs";

export interface PickedFile {
  readonly name: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

export interface ParsedPackage {
  readonly manifest: PluginPackage;
  readonly manifestBytes: Uint8Array<ArrayBuffer>;
  readonly module: Uint8Array<ArrayBuffer>;
  /** The files the manifest lists, by name, in its order. */
  readonly files: readonly PickedFile[];
}

/** The package manifest's file name. */
export const MANIFEST_NAME = "yggdrasil-plugin.json";

export type PackageProblem =
  /** Not one package manifest and one `.js` or `.mjs` file. */
  | { readonly code: "files" }
  /** A file the manifest lists was not picked. */
  | { readonly code: "missing"; readonly name: string }
  /** A picked file the manifest does not list. */
  | { readonly code: "extra"; readonly name: string }
  | { readonly code: "json" }
  | { readonly code: "invalid"; readonly pointer: string; readonly detail: string }
  /** A provided ref outside the package's ID. */
  | { readonly code: "namespace"; readonly ref: string }
  /** The module's SHA-384 (or that of the file `name`) differs from the manifest's integrity. */
  | { readonly code: "integrity"; readonly name?: string };

export function isPackageProblem(value: ParsedPackage | PackageProblem): value is PackageProblem {
  return "code" in value;
}

/** `sha384-` and the base64 SHA-384 of `bytes`: their Subresource Integrity. */
export async function integrityOf(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-384", bytes));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return `sha384-${btoa(binary)}`;
}

/** The refs of `manifest.provides` that lie outside its ID's namespace. */
export function outsideNamespace(manifest: PluginPackage): string[] {
  const refs = [
    ...(manifest.provides.modalities ?? []),
    ...(manifest.provides.annotationTypes ?? []),
  ];
  return refs.filter((ref) => {
    const id = ref.split("@")[0] ?? "";
    return id !== manifest.id && !id.startsWith(`${manifest.id}.`);
  });
}

/**
 * The package's manifest among the picked files: `yggdrasil-plugin.json`, or the only JSON file
 * when it was renamed (packages before contracts 1.52.0 had no other).
 */
function manifestOf(files: readonly PickedFile[]): PickedFile | undefined {
  const named = files.filter((file) => file.name === MANIFEST_NAME);
  if (named.length === 1) return named[0];
  const json = files.filter((file) => file.name.toLowerCase().endsWith(".json"));
  return json.length === 1 ? json[0] : undefined;
}

export async function parsePackage(
  files: readonly PickedFile[],
): Promise<ParsedPackage | PackageProblem> {
  const manifestFile = manifestOf(files);
  const modules = files.filter((file) => /\.m?js$/i.test(file.name));
  const [moduleFile] = modules;
  if (!manifestFile || !moduleFile || modules.length !== 1) return { code: "files" };
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestFile.bytes));
  } catch {
    return { code: "json" };
  }
  const checked = validate("urn:ygg:schema:plugin:package:1", data);
  if (!checked.ok) {
    const [error] = checked.errors;
    return {
      code: "invalid",
      pointer: error?.instancePath || "/",
      detail: error?.message ?? "",
    };
  }
  const [outside] = outsideNamespace(checked.value);
  if (outside !== undefined) return { code: "namespace", ref: outside };
  if ((await integrityOf(moduleFile.bytes)) !== checked.value.integrity) {
    return { code: "integrity" };
  }
  const listed = checked.value.files ?? [];
  const picked = new Map(
    files
      .filter((file) => file !== manifestFile && file !== moduleFile)
      .map((file) => [file.name, file]),
  );
  for (const { name } of listed) {
    if (!picked.has(name)) return { code: "missing", name };
  }
  const names = new Set(listed.map(({ name }) => name));
  for (const name of picked.keys()) {
    if (!names.has(name)) return { code: "extra", name };
  }
  const packaged: PickedFile[] = [];
  for (const { name, integrity } of listed) {
    const file = picked.get(name);
    if (!file) return { code: "missing", name };
    if ((await integrityOf(file.bytes)) !== integrity) return { code: "integrity", name };
    packaged.push(file);
  }
  return {
    manifest: checked.value,
    manifestBytes: manifestFile.bytes,
    module: moduleFile.bytes,
    files: packaged,
  };
}
