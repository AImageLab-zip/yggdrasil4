import { describe, expect, it } from "vitest";
import { docPages, pagePath, parsePage, runDocTool } from "./docs.ts";

describe("the bundled documentation", () => {
  it("parses a page's frontmatter and drops MDX imports", () => {
    const page = parsePage(
      "cli",
      '---\ntitle: Bulk upload\ndescription: "The ygg command."\n---\n\nimport { x } from "../config.ts";\n\nText.\n',
    );
    expect(page).toEqual({
      path: "cli",
      title: "Bulk upload",
      description: "The ygg command.",
      text: "Text.",
    });
    expect(pagePath("../../x/docs/index.md")).toBe("");
    expect(pagePath("../../x/docs/annotate.md")).toBe("annotate");
  });

  it("holds the docs pages in both languages", async () => {
    const en = await docPages("en");
    const it = await docPages("it");
    expect(en.map((page) => page.path)).toContain("annotate");
    expect(it.map((page) => page.path)).toEqual(en.map((page) => page.path));
    expect(en.find((page) => page.path === "annotate")?.title).toBe("Annotating");
  });

  it("answers the tools", async () => {
    const pages = await docPages("en");
    const read: string[] = [];
    const call = (name: string, input: Record<string, unknown>) =>
      ({ type: "tool-use", id: "c", name, input }) as const;
    const list = JSON.parse((await runDocTool(pages, call("list_docs", {}), () => {})).content) as {
      path: string;
    }[];
    expect(list.map((entry) => entry.path)).toContain("export");
    const page = await runDocTool(pages, call("read_doc", { path: "/docs/annotate/" }), (p) =>
      read.push(p.path),
    );
    expect(page.isError).toBe(false);
    expect(page.content).toContain("Annotation mode");
    expect(read).toEqual(["annotate"]);
    expect((await runDocTool(pages, call("read_doc", { path: "nope" }), () => {})).isError).toBe(
      true,
    );
  });
});
