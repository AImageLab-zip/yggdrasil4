import { uuidv7 } from "@yggdrasil/crypto";
import type { Manifest } from "@yggdrasil/specs";
import { createIntl } from "react-intl";
import { describe, expect, it } from "vitest";
import type { ProjectIndex } from "../data/projectIndex.ts";
import { locale, messages } from "../i18n/index.ts";
import { registry } from "../plugins.ts";
import type { Annotation, OpenedAnnotation } from "./api.ts";
import { linkableAnnotations } from "./references.ts";

const intl = createIntl({ locale, messages });
const manifest = {
  manifestVersion: 1,
  modalities: [{ id: "ct", plugin: "ygg.volume@1" }],
  tasks: [
    {
      id: "lesion",
      name: "Lesion",
      type: "ygg.geometry.point@1",
      level: "series",
      modality: "ct",
      config: { labels: [{ id: "tumour", name: "Tumour", color: "#E5484D" }] },
    },
    { id: "grade", name: "Grade", type: "ygg.value.text@1", level: "patient" },
    {
      id: "same",
      name: "Same",
      type: "ygg.relation.link@1",
      level: "patient",
      config: { relations: [{ id: "same", name: "Same" }] },
    },
  ],
} as unknown as Manifest;

const [study1, study2, series1, series2] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
const index = {
  studies: new Map([
    [study1, { id: study1, ordinal: 0, meta: { kind: "study", timepoint: "Baseline" } }],
    [study2, { id: study2, ordinal: 1, meta: { kind: "study" } }],
  ]),
  series: new Map([
    [series1, { id: series1, modality: "ct", meta: { kind: "series", description: "Chest" } }],
    [series2, { id: series2, modality: "ct", meta: { kind: "series" } }],
  ]),
} as unknown as ProjectIndex;

function opened(
  task: string,
  body: object,
  where: { study?: string; series?: string } = {},
  deleted = false,
): OpenedAnnotation {
  const row = {
    id: uuidv7(),
    task: `${task}@1`,
    target: where.series ? { kind: "series", id: where.series } : { kind: "patient", id: "p" },
    studyId: where.study ?? null,
    seriesId: where.series ?? null,
    deletedAt: deleted ? "2026-10-11T00:00:00Z" : null,
  } as unknown as Annotation;
  return { row, body };
}

describe("the annotations a relation may link", () => {
  it("names shapes after their task, label and number, and places them", () => {
    const first = opened("lesion", { label: "tumour" }, { study: study1, series: series1 });
    const second = opened("lesion", { label: "tumour" }, { study: study1, series: series1 });
    const later = opened("lesion", { label: "tumour" }, { study: study2, series: series2 });
    const linkable = linkableAnnotations(
      intl,
      [
        later,
        first,
        second,
        opened("grade", { text: "x" }),
        opened("same", { links: [] }),
        opened("lesion", { label: "tumour" }, { study: study1, series: series1 }, true),
      ],
      manifest,
      registry,
      index,
      (name) => (typeof name === "string" ? name : "…"),
    );
    // Numbered in creation (ID) order per task, target and label.
    const byId = new Map(linkable.map((item) => [item.id, item]));
    const [early, late] = [first, second].sort((a, b) => (a.row.id < b.row.id ? -1 : 1));
    expect(byId.get(early?.row.id ?? "")?.label).toBe("Lesion: Tumour 1");
    expect(byId.get(late?.row.id ?? "")?.label).toBe("Lesion: Tumour 2");
    expect(byId.get(first.row.id)).toMatchObject({
      taskId: "lesion",
      description: "Baseline › Chest",
    });
    expect(byId.get(later.row.id)).toMatchObject({
      label: "Lesion: Tumour 1",
      description: "2 › ct",
    });
    expect(linkable.map(({ label }) => label).sort()).toEqual([
      "Grade",
      "Lesion: Tumour 1",
      "Lesion: Tumour 1",
      "Lesion: Tumour 2",
    ]);
  });
});
