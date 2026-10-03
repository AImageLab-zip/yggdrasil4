import { validate } from "@yggdrasil/specs";
import type { AnnotationTypePlugin } from "./annotation-type.ts";
import type { ModalityPlugin } from "./modality.ts";
import { parsePluginRef, pluginRef } from "./refs.ts";

/**
 * The plugins an app has loaded, resolved by `id@major` refs. Registration checks each plugin
 * against the public contract, so a broken plugin fails when it loads rather than when it is used.
 */
export class PluginRegistry {
  readonly #modalities = new Map<string, ModalityPlugin>();
  readonly #types = new Map<string, AnnotationTypePlugin>();

  registerModality(plugin: ModalityPlugin): this {
    const checked = validate("urn:ygg:schema:modality:descriptor:1", plugin.descriptor);
    if (!checked.ok) {
      throw new Error(`invalid modality descriptor: ${JSON.stringify(checked.errors)}`);
    }
    const ref = pluginRef(plugin.descriptor);
    checkDeidCatalog(ref, plugin);
    add(this.#modalities, ref, plugin);
    return this;
  }

  // Each type narrows Body and Config; the registry hands them back as unknown.
  // biome-ignore lint/suspicious/noExplicitAny: plugin generics are invariant in Body and Config.
  registerAnnotationType(plugin: AnnotationTypePlugin<any, any>): this {
    if (!validate("urn:ygg:schema:common:1#/$defs/pluginId", plugin.id).ok) {
      throw new Error(`invalid annotation type ID ${plugin.id}`);
    }
    if (!validate("urn:ygg:schema:common:1#/$defs/semver", plugin.version).ok) {
      throw new Error(`${plugin.id}: version ${plugin.version} is not semver`);
    }
    if (plugin.levels.length === 0) throw new Error(`${plugin.id}: no task levels`);
    add(this.#types, pluginRef(plugin), plugin);
    return this;
  }

  /** The modality plugin a manifest entry's `plugin` ref names. */
  modality(ref: string): ModalityPlugin | undefined {
    return parsePluginRef(ref) ? this.#modalities.get(ref) : undefined;
  }

  /** The annotation type a task's `type` ref names. */
  annotationType(ref: string): AnnotationTypePlugin | undefined {
    return parsePluginRef(ref) ? this.#types.get(ref) : undefined;
  }

  /** Every modality plugin, in registration order. */
  modalities(): ModalityPlugin[] {
    return [...this.#modalities.values()];
  }

  /** Every annotation type, in registration order. */
  annotationTypes(): AnnotationTypePlugin[] {
    return [...this.#types.values()];
  }
}

function add<T>(plugins: Map<string, T>, ref: string, plugin: T): void {
  if (plugins.has(ref)) throw new Error(`${ref} is already registered`);
  plugins.set(ref, plugin);
}

/** The catalog labels exactly the profiles and options the descriptor declares. */
function checkDeidCatalog(ref: string, { descriptor, deid }: ModalityPlugin): void {
  const same = (declared: readonly string[] = [], labelled: readonly { id: string }[] = []) => {
    const ids = new Set(labelled.map(({ id }) => id));
    return (
      ids.size === labelled.length &&
      ids.size === declared.length &&
      declared.every((id) => ids.has(id))
    );
  };
  if (
    !same(descriptor.deid?.profiles, deid?.profiles) ||
    !same(descriptor.deid?.options, deid?.options)
  ) {
    throw new Error(`${ref}: the de-identification catalog must match descriptor.deid`);
  }
}
