/**
 * One set of date formats (`DateTime.tsx`): no page passes its own `formatDate`/`formatTime`
 * options or `<FormattedDate>` styles, but where a line just above says why its format is its
 * own (`date: own format`, a chart axis, say). Checked here for the console, releases,
 * processors, snapshots and statistics, which the audit found full of ad hoc formats.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const ROOT = `${join(import.meta.dirname, "..")}/`;
const CHECKED = ["admin", "export", "processors", "snapshots", "stats"];
const AD_HOC = /intl\.format(?:Date|Time)\([^)]*\{|<FormattedDate\b|<FormattedTime\b/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

it("formats dates through formatDateTime or <DateTime>", () => {
  const found: string[] = [];
  for (const file of CHECKED.flatMap((dir) => sources(join(ROOT, dir)))) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (!AD_HOC.test(line)) return;
      const above = lines.slice(Math.max(0, i - 2), i).join("\n");
      if (!above.includes("date: own format")) found.push(`${file.slice(ROOT.length)}:${i + 1}`);
    });
  }
  expect(found).toEqual([]);
});
