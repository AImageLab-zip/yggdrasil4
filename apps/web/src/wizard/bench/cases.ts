/**
 * The describe benchmark's cases (architecture §40): a researcher's description of a project
 * (`cases/<id>.md`) and the manifest an expert would set up from it (`cases/<id>.json`), which
 * passes the wizard's checks (`bench.test.ts`).
 */
const descriptions = import.meta.glob<string>("./cases/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});
const manifests = import.meta.glob<string>("./cases/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
});

export interface BenchCase {
  /** The file name without its extension, such as `liver-ct`. */
  readonly id: string;
  readonly description: string;
  /** The expected manifest's text. */
  readonly expected: string;
}

const id = (path: string) => path.slice(path.lastIndexOf("/") + 1, path.lastIndexOf("."));

export const CASES: readonly BenchCase[] = Object.entries(descriptions)
  .map(([path, description]) => {
    const expected = Object.entries(manifests).find(([other]) => id(other) === id(path))?.[1];
    if (expected === undefined) throw new Error(`No expected manifest for ${id(path)}`);
    return { id: id(path), description: description.trim(), expected };
  })
  .sort((a, b) => a.id.localeCompare(b.id));
