/**
 * A plugin package as a superadmin picks it (WP-103): the package manifest
 * (`yggdrasil-plugin.json`, `urn:ygg:schema:plugin:package:1`) and the plugin's ES module, checked
 * here before anything is sent. The server checks the same again.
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
}

export type PackageProblem =
  /** Not one `.json` file and one `.js` or `.mjs` file. */
  | { readonly code: "files" }
  | { readonly code: "json" }
  | { readonly code: "invalid"; readonly pointer: string; readonly detail: string }
  /** A provided ref outside the package's ID. */
  | { readonly code: "namespace"; readonly ref: string }
  /** The module's SHA-384 differs from the manifest's integrity. */
  | { readonly code: "integrity" };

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

export async function parsePackage(
  files: readonly PickedFile[],
): Promise<ParsedPackage | PackageProblem> {
  const manifests = files.filter((file) => file.name.toLowerCase().endsWith(".json"));
  const modules = files.filter((file) => /\.m?js$/i.test(file.name));
  const [manifestFile] = manifests;
  const [moduleFile] = modules;
  if (files.length !== 2 || !manifestFile || !moduleFile) return { code: "files" };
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
  return { manifest: checked.value, manifestBytes: manifestFile.bytes, module: moduleFile.bytes };
}
