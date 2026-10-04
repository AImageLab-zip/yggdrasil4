/**
 * Starter templates (spec §11): the manifests in `specs/templates/`, as their exact text, so a
 * project started from one publishes the template's bytes.
 */
const files = import.meta.glob<string>("../../../../specs/templates/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
});

export interface StarterTemplate {
  /** The file name without `.json`, such as `brain-tumour-mri`. */
  readonly id: string;
  readonly text: string;
}

export const STARTER_TEMPLATES: readonly StarterTemplate[] = Object.entries(files)
  .map(([path, text]) => ({ id: path.slice(path.lastIndexOf("/") + 1, -".json".length), text }))
  .sort((a, b) => a.id.localeCompare(b.id));
