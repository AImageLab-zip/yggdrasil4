import { classificationTypes } from "@yggdrasil/annotation-classification";
import { geometryTypes } from "@yggdrasil/annotation-geometry";
import { segmentationTypes } from "@yggdrasil/annotation-segmentation";
import { valueTypes } from "@yggdrasil/annotation-values";
import { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Manifest } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import type { Annotation, OpenedAnnotation } from "../annotate/api.ts";
import { statsOpinion, statsTasks } from "./input.ts";

const registry = new PluginRegistry();
for (const type of [
  ...classificationTypes,
  ...valueTypes,
  ...segmentationTypes,
  ...geometryTypes,
]) {
  registry.registerAnnotationType(type);
}

const manifest = {
  manifestVersion: 1,
  modalities: [{ id: "ct", plugin: "ygg.volume@1" }],
  tasks: [
    {
      id: "grade",
      name: "Grade",
      type: "ygg.classification.ordinal@1",
      level: "patient",
      readers: 2,
      config: {
        scale: [
          { id: "g1", name: "1" },
          { id: "g2", name: "2" },
        ],
      },
    },
    { id: "ok", name: "OK", type: "ygg.classification.boolean@1", level: "patient" },
    { id: "size", name: "Size", type: "ygg.value.number@1", level: "patient", consensus: "mean" },
    { id: "note", name: "Note", type: "ygg.value.text@1", level: "patient" },
    {
      id: "seg",
      name: "Seg",
      type: "ygg.segmentation.labelmap@1",
      level: "series",
      modality: "ct",
      config: { labels: [{ id: "liver", name: "Liver", color: "#E5484D" }] },
    },
  ],
} as unknown as Manifest;

function opened(task: string, type: string, body: object, extra: Partial<Annotation> = {}) {
  const row = {
    id: "a1",
    task: `${task}@1`,
    type,
    target: { kind: "patient", id: "p1" },
    status: "submitted",
    revision: 1,
    modified: "2026-10-11T10:00:00Z",
    deletedAt: null,
    seriesId: null,
    siteId: "site",
    provenance: { actor: { kind: "user", id: "u1" }, method: "manual" },
    ...extra,
  } as unknown as Annotation;
  return { row, body } satisfies OpenedAnnotation;
}

describe("the statistics' input", () => {
  const tasks = statsTasks(manifest, registry);

  it("gives each task the scale its type compares on", () => {
    expect(
      tasks.map(({ id, kind, categories, rule, readers }) => [id, kind, categories, rule, readers]),
    ).toEqual([
      ["grade", "ordinal", ["g1", "g2"], "median", 2],
      ["ok", "nominal", ["yes", "no"], "majority-vote", 1],
      ["size", "interval", [], "mean", 1],
      ["note", "none", [], "adjudicator", 1],
      ["seg", "mask", ["liver"], "staple", 1],
    ]);
  });

  it("reads opinions, not drafts or rejected work", () => {
    const [grade, ok, size] = tasks;
    expect(
      statsOpinion(
        opened("grade", "ygg.classification.ordinal@1", { level: "g2" }),
        grade,
        registry,
      ),
    ).toMatchObject({
      reader: "u1",
      value: "g2",
      done: true,
      site: "site",
      date: Date.parse("2026-10-11T10:00:00Z"),
    });
    expect(
      statsOpinion(opened("ok", "ygg.classification.boolean@1", { value: false }), ok, registry)
        ?.value,
    ).toBe("no");
    expect(
      statsOpinion(
        opened("size", "ygg.value.number@1", { value: 4 }, { status: "draft" }),
        size,
        registry,
      ),
    ).toBeUndefined();
    expect(
      statsOpinion(
        opened("size", "ygg.value.number@1", { value: 4 }, { status: "rejected" }),
        size,
        registry,
      ),
    ).toBeUndefined();
  });

  it("leaves out a revision its author did not sign (WP-107)", () => {
    const [grade] = tasks;
    const item = opened("grade", "ygg.classification.ordinal@1", { level: "g2" });
    expect(
      statsOpinion(
        { ...item, authorship: { verified: false, reason: "unsigned" } },
        grade,
        registry,
      ),
    ).toBeUndefined();
    expect(
      statsOpinion(
        { ...item, authorship: { verified: true, signer: "u1", current: true } },
        grade,
        registry,
      ),
    ).toMatchObject({ value: "g2" });
  });

  it("marks a consensus and a processor's proposal", () => {
    const [grade] = tasks;
    const consensus = statsOpinion(
      opened("grade", "ygg.classification.ordinal@1", { level: "g1" }, { consensus: "median" }),
      grade,
      registry,
    );
    expect(consensus).toMatchObject({ consensus: true, reader: "" });
    const proposal = statsOpinion(
      opened("grade", "ygg.classification.ordinal@1", { level: "g1" }, {
        status: "proposal",
        provenance: { actor: { kind: "processor", id: "net", version: "1" }, method: "automatic" },
      } as Partial<Annotation>),
      grade,
      registry,
    );
    expect(proposal).toMatchObject({ reader: "processor:net", done: false });
  });

  it("names a mask's labels", () => {
    const seg = tasks[4];
    const mask = statsOpinion(
      opened("seg", "ygg.segmentation.labelmap@1", {
        mask: { asset: "0192f0f0-0000-7000-8000-000000000001", encoding: "nifti+gzip" },
        segments: [{ value: 1, label: "liver" }],
      }),
      seg,
      registry,
    );
    expect(mask?.labels).toEqual(["liver"]);
  });
});
