// @vitest-environment node
// Every tour is a valid `urn:ygg:schema:guides:tour:1` document whose messages exist and whose
// steps point at anchors the source declares: the built-in page tours, and the tours generated
// from the starter templates.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { type Manifest, type Tour, type TourText, validate } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { registry } from "../plugins.ts";
import { uploadTour, workspaceTour } from "./generate.ts";
import { TOUR_MESSAGES } from "./messages.ts";
import { TOURS } from "./tours.ts";
import { WHATS_NEW } from "./whatsNew.ts";

const repo = path.resolve(import.meta.dirname, "../../../..");

/** Source files whose components render in the app (tests excluded). */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const roots = [
  "apps/web/src",
  "packages/ui/src",
  "packages/viewer-shell/src",
  "packages/cornerstone/src",
  ...readdirSync(path.join(repo, "plugins")).map((plugin) => `plugins/${plugin}/src`),
];

/** The expression of an attribute `{…}` starting at `start` (the opening brace), braces balanced. */
function expression(text: string, start: number): string {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(start + 1, i);
  }
  return "";
}

const escapeRegExp = (literal: string) => literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The anchors the source declares: literal `data-guide` values (and the `guide` props that become
 * them), and template literals as patterns, their `${…}` parts standing for any LocalId.
 */
function declaredAnchors(): { literals: Set<string>; patterns: RegExp[] } {
  const literals = new Set<string>();
  const patterns: RegExp[] = [];
  for (const root of roots) {
    for (const file of sources(path.join(repo, root))) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/(?:\bdata-guide|\bguide)=(?:"([^"]*)"|\{)/g)) {
        if (match[1] !== undefined) {
          literals.add(match[1]);
          continue;
        }
        const expr = expression(text, (match.index ?? 0) + match[0].length - 1);
        for (const [, template] of expr.matchAll(/`([^`]*)`/g)) {
          const parts = (template ?? "").split(/\$\{[^}]*\}/);
          patterns.push(new RegExp(`^${parts.map(escapeRegExp).join("[A-Za-z0-9._-]+")}$`));
        }
        for (const [, literal] of expr.matchAll(/"([^"]*)"/g)) literals.add(literal ?? "");
      }
      for (const [, literal] of text.matchAll(/"data-guide": "([^"]*)"/g)) {
        literals.add(literal ?? "");
      }
    }
  }
  return { literals, patterns };
}

const declared = declaredAnchors();
const isDeclared = (anchor: string) =>
  declared.literals.has(anchor) || declared.patterns.some((pattern) => pattern.test(anchor));

const texts = (tour: Tour): TourText[] =>
  tour.steps.flatMap((step) => [...(step.title ? [step.title] : []), ...step.body]);

function undeclared(tour: Tour): string[] {
  return tour.steps.flatMap((step) =>
    [step.anchor, ...(step.within ? [step.within] : [])].filter((anchor) => !isDeclared(anchor)),
  );
}

function unknownMessages(tour: Tour): string[] {
  return texts(tour).flatMap((text) =>
    "message" in text && !TOUR_MESSAGES.has(text.message) ? [text.message] : [],
  );
}

const templatesDir = path.join(repo, "specs/templates");
const templates = readdirSync(templatesDir)
  .filter((file) => file.endsWith(".json"))
  .map((file) => ({
    name: file.replace(/\.json$/, ""),
    manifest: JSON.parse(readFileSync(path.join(templatesDir, file), "utf8")) as Manifest,
  }));

const options = {
  registry,
  text: (value: unknown) => (typeof value === "string" ? value : ""),
  list: (items: readonly string[]) => items.join(", "),
};

const generated: [string, Tour][] = templates.flatMap(({ name, manifest }) => [
  [`workspace of ${name}`, workspaceTour({ ...options, manifest })] as [string, Tour],
  [`upload of ${name}`, uploadTour({ ...options, manifest })] as [string, Tour],
]);

// A box task's region-level tasks get a step of their own (WP-56); no template has any.
const dental = templates.find(({ name }) => name === "dental-cbct")?.manifest as Manifest;
generated.push([
  "workspace with region tasks",
  workspaceTour({
    ...options,
    manifest: {
      ...dental,
      tasks: [
        ...dental.tasks,
        {
          id: "visibility",
          name: "Visibility",
          type: "ygg.classification.boolean@1",
          level: "region",
          regionOf: "landmarks",
          required: true,
        },
      ] as Manifest["tasks"],
    },
  }),
]);

const builtIn = Object.entries(TOURS) as [string, Tour][];

describe("built-in tours", () => {
  const files = readdirSync(path.join(import.meta.dirname, "tours"));

  it("are every file of tours/, named by ID", () => {
    expect(files.map((file) => file.replace(/\.json$/, "")).sort()).toEqual(
      builtIn.map(([id]) => id).sort(),
    );
    for (const [id, tour] of builtIn) expect(tour.id).toBe(id);
  });

  it.each(builtIn)("%s is a valid tour", (_, tour) => {
    const result = validate("urn:ygg:schema:guides:tour:1", tour);
    expect(result.ok ? [] : result.errors).toEqual([]);
  });

  it.each(builtIn)("%s names existing messages", (_, tour) => {
    expect(unknownMessages(tour)).toEqual([]);
  });

  it.each(builtIn)("%s points at anchors the source declares", (_, tour) => {
    expect(undeclared(tour)).toEqual([]);
  });

  it('list each "what\'s new" entry once', () => {
    const ids = WHATS_NEW.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("tours generated from the starter templates", () => {
  it("cover every template", () => {
    expect(templates).toHaveLength(4);
  });

  it.each(generated)("the %s is valid", (_, tour) => {
    const result = validate("urn:ygg:schema:guides:tour:1", tour);
    expect(result.ok ? [] : result.errors).toEqual([]);
  });

  it.each(generated)("the %s names existing messages", (_, tour) => {
    expect(unknownMessages(tour)).toEqual([]);
  });

  it.each(generated)("the %s points at anchors the source declares", (_, tour) => {
    expect(undeclared(tour)).toEqual([]);
  });
});

describe("the anchor scan", () => {
  it("finds literals, conditional literals, `guide` props and template patterns", () => {
    expect(isDeclared("guide-button")).toBe(true);
    expect(isDeclared("viewer-toolbar")).toBe(true);
    expect(isDeclared("tool-palette")).toBe(true);
    expect(isDeclared("wizard-public")).toBe(true);
    expect(isDeclared("task-tumor-seg")).toBe(true);
    expect(isDeclared("labelmap-label-core")).toBe(true);
    expect(isDeclared("no-such-anchor")).toBe(false);
  });
});
