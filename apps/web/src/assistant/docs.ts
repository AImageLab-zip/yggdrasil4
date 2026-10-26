/**
 * The documentation the in-app help reads (architecture §40): the landing site's docs pages
 * (`apps/landing/src/content/docs/docs`, Italian under `it/docs`), bundled with the app as text
 * and loaded only when the help first needs them. The help's tools (`list_docs`, `read_doc`) run
 * here, so the model reads the documentation of this very build.
 */
import type { ToolResult, ToolUse } from "./assistant.tsx";

const EN = import.meta.glob<string>("../../../landing/src/content/docs/docs/*.{md,mdx}", {
  query: "?raw",
  import: "default",
});
const IT = import.meta.glob<string>("../../../landing/src/content/docs/it/docs/*.{md,mdx}", {
  query: "?raw",
  import: "default",
});

/** One page: its path under `docs/` (`annotate`; `` for the index), title and text. */
export interface DocPage {
  readonly path: string;
  readonly title: string;
  readonly description: string;
  readonly text: string;
}

const MAX_PAGE = 60_000;

/** A page's path from its file name: `…/annotate.md` → `annotate`, `index` → ``. */
export function pagePath(file: string): string {
  const name = (file.split("/").pop() ?? "").replace(/\.mdx?$/, "");
  return name === "index" ? "" : name;
}

/** The frontmatter's title and description, and the text without it and MDX imports. */
export function parsePage(path: string, raw: string): DocPage {
  let body = raw;
  let title = path;
  let description = "";
  const front = /^---\n([\s\S]*?)\n---\n/.exec(raw);
  if (front) {
    body = raw.slice(front[0].length);
    for (const line of (front[1] ?? "").split("\n")) {
      const match = /^(title|description):\s*(.*)$/.exec(line);
      if (!match) continue;
      const value = (match[2] ?? "").replace(/^["']|["']$/g, "").trim();
      if (match[1] === "title") title = value;
      else description = value;
    }
  }
  const text = body
    .split("\n")
    .filter((line) => !/^import .* from ["'].*["'];?$/.test(line))
    .join("\n")
    .trim()
    .slice(0, MAX_PAGE);
  return { path, title, description, text };
}

const loaded = new Map<string, Promise<DocPage[]>>();

/** The documentation in the app's language (Italian when it is, English otherwise). */
export function docPages(locale: string): Promise<DocPage[]> {
  const key = locale.startsWith("it") ? "it" : "en";
  let pages = loaded.get(key);
  if (!pages) {
    const files = key === "it" ? IT : EN;
    pages = Promise.all(
      Object.entries(files).map(async ([file, load]) => parsePage(pagePath(file), await load())),
    ).then((all) => all.sort((a, b) => a.path.localeCompare(b.path)));
    loaded.set(key, pages);
  }
  return pages;
}

/** Runs `list_docs` or `read_doc`; `read` records the pages read. */
export async function runDocTool(
  pages: readonly DocPage[],
  call: ToolUse,
  read: (page: DocPage) => void,
): Promise<ToolResult> {
  switch (call.name) {
    case "list_docs":
      return {
        content: JSON.stringify(
          pages.map(({ path, title, description }) => ({ path, title, description })),
        ),
        isError: false,
      };
    case "read_doc": {
      const wanted = call.input?.path;
      const path = typeof wanted === "string" ? wanted.replace(/^\/?(docs\/)?|\/$/g, "") : "";
      const page = pages.find((candidate) => candidate.path === path);
      if (!page) return { content: `No page ${String(wanted)}.`, isError: true };
      read(page);
      return { content: page.text, isError: false };
    }
    default:
      return { content: `No tool ${call.name}.`, isError: true };
  }
}
