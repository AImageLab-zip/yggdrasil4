import type { Task } from "@yggdrasil/specs";
import { createIntl } from "react-intl";
import { describe, expect, it } from "vitest";
import type { DatasetStats, TaskStats } from "./compute.ts";
import { datasetCard, type MethodsFacts, methodsParagraph } from "./methods.tsx";

const intl = createIntl({ locale: "en", messages: {}, onError: () => undefined });

const dataset: DatasetStats = {
  patients: 40,
  studies: 41,
  series: 80,
  images: 9000,
  bySite: [
    { key: "mo", patients: 30, studies: 31, series: 60, images: 7000 },
    { key: "bo", patients: 10, studies: 10, series: 20, images: 2000 },
  ],
  byModality: [{ key: "ct", patients: 40, studies: 41, series: 80, images: 9000 }],
  byTimepoint: [],
  byScanner: [{ key: "Acme | Scan", patients: 40, studies: 41, series: 80, images: 9000 }],
  bySpacing: [],
  byThickness: [],
};

const grade: Task = {
  id: "grade",
  name: "Grade",
  type: "ygg.classification.single@1",
  level: "patient",
  readers: 2,
  split: { design: "balanced", seed: 7 },
  randomAssist: { percent: 50, seed: 3 },
  correction: true,
  config: {},
} as Task;

const stats: TaskStats = {
  task: "grade",
  kind: "nominal",
  targets: 40,
  completed: 40,
  opinions: 80,
  shared: 40,
  group: [
    { measure: "fleiss", value: 0.5, items: 40, low: 0.21, high: 0.76 },
    { measure: "alpha-nominal", value: 0.51, items: 40 },
  ],
  pairs: [],
  readers: [
    { reader: "u1", items: 40, distribution: {}, withConsensus: [] },
    { reader: "u2", items: 40, distribution: {}, withConsensus: [] },
    { reader: "processor:sam", items: 3, distribution: {}, withConsensus: [] },
  ],
  distribution: [],
  annotated: 40,
  prevalence: [
    { label: "low", targets: 20 },
    { label: "high", targets: 30 },
  ],
  extents: [],
  hard: [],
  coverage: [],
};

const facts: MethodsFacts = {
  title: "Liver | study",
  source: { kind: "snapshot", name: "v1.0", sealed: "2026-10-01T10:00:00Z", consensus: true },
  filtered: false,
  dataset,
  tasks: [
    {
      task: grade,
      name: "Grade",
      stats,
      rule: "majority-vote",
      annotators: 2,
      processors: ["SAM"],
      confidence: "Grade confidence",
    },
  ],
  siteName: (id) => ({ mo: "Modena", bo: "Bologna" })[id] ?? id,
  modalityName: (id) => id.toUpperCase(),
  categoryName: (_task, id) => ({ low: "Low", high: "High" })[id] ?? id,
  measureName: (measure) => (measure === "fleiss" ? "Fleiss' kappa" : measure),
  figureText: (figure) => (figure.value === null ? "n/a" : figure.value.toFixed(2)),
};

describe("the methods paragraph", () => {
  it("states the data, the design, independence, options and agreement with its interval", () => {
    const text = methodsParagraph(intl, facts);
    // A paragraph per topic: data, tasks, (effort), methods.
    expect(text.split("\n\n").length).toBeGreaterThanOrEqual(3);
    expect(text.split("\n\n")[0]).toContain("dataset snapshot v1.0");
    expect(text).toContain("dataset snapshot v1.0, sealed on October 1, 2026");
    expect(text).toContain("a recorded consensus replaces the readings it combines");
    expect(text).toContain(
      "40 patients, 41 studies and 80 series (9,000 images) from 2 sites; modalities: CT.",
    );
    expect(text).toContain(
      "Grade was annotated per patient: each item was assigned to 2 readers, with loads balanced.",
    );
    expect(text).toContain("seeded (seed 7)");
    expect(text).toContain("2 readers took part.");
    expect(text).toContain("Readings were independent");
    expect(text).toContain("A correction stage followed");
    expect(text).toContain("The consensus of several readings is the majority vote.");
    expect(text).toContain("Proposals of SAM counted as readings.");
    expect(text).toContain("AI help was offered on a random 50% of the items (seed 3)");
    expect(text).toContain("(Grade confidence)");
    expect(text).toContain(
      "Agreement between readers: Fleiss' kappa 0.50 (95% CI 0.21 to 0.76; 40 items).",
    );
    expect(text).toContain("95% percentile bootstrap intervals");
    expect(text).toContain("Yggdrasil by AImageLab");
  });

  it("names the current annotations, and leaves an interval out when there is none", () => {
    const [entry] = facts.tasks;
    const text = methodsParagraph(intl, {
      ...facts,
      source: { kind: "current", at: Date.UTC(2026, 9, 26) },
      filtered: true,
      tasks: entry
        ? [
            {
              ...entry,
              task: { ...grade, split: undefined, randomAssist: undefined, correction: false },
              stats: { ...stats, group: [{ measure: "fleiss", value: 0.5, items: 3 }] },
            },
          ]
        : [],
    });
    expect(text).toContain("computed on October 26, 2026 from the annotations as they stood");
    expect(text).toContain("filters");
    expect(text).toContain("the first 2 readers to open an item read it");
    // Three items: no figure printed as a result.
    expect(text).toContain("Agreement between readers was not estimated (3 items).");
    expect(text).not.toContain("Fleiss' kappa 0.50");
    expect(text).not.toContain("seed");
    expect(text).not.toContain("bootstrap");
  });

  it("states the hidden repeat items and the readers' agreement with themselves", () => {
    const [entry] = facts.tasks;
    if (!entry) throw new Error("no task");
    const repeated = { ...grade, repeat: { percent: 20, seed: 5, after: 3 } } as Task;
    const text = methodsParagraph(intl, {
      ...facts,
      tasks: [
        {
          ...entry,
          task: repeated,
          repeat: {
            figures: [
              { measure: "fleiss", value: 0.9, items: 6 },
              { measure: "fleiss", value: 0.62, items: 5 },
            ],
            items: 8,
          },
        },
      ],
    });
    expect(text).toContain(
      "On a random 20% of the items (seed 5), each reader was shown an item they had read again, without being told, after 3 other items",
    );
    expect(text).toContain(
      "Agreement of readers with themselves: Fleiss' kappa from 0.62 to 0.90 (2 readers, 8 items read twice).",
    );
    // Without second readings yet, the design alone.
    const plain = methodsParagraph(intl, { ...facts, tasks: [{ ...entry, task: repeated }] });
    expect(plain).toContain("each reader was shown an item they had read again");
    expect(plain).not.toContain("with themselves:");
  });
});

describe("the dataset card", () => {
  it("is Markdown with the counts, protocol, labels and an agreement table", () => {
    const card = datasetCard(intl, facts, Date.UTC(2026, 9, 26));
    expect(card.startsWith("# Liver \\| study: dataset card\n")).toBe(true);
    expect(card).toContain("- Modena: 30\n- Bologna: 10");
    expect(card).toContain("- Acme \\| Scan: 80");
    expect(card).toContain("### Grade");
    expect(card).toContain("Labels (share of annotated items): Low 50%, High 75%.");
    expect(card).toContain("| Grade | Fleiss' kappa | 0.50 | 0.21 – 0.76 | 40 |");
    expect(card).toContain("## Methods");
    expect(card).toContain("Generated by Yggdrasil by AImageLab on October 26, 2026.");
    expect(card).not.toContain("## Annotation effort");
  });

  it("has a table of the annotation effort per task when the page has the process log", () => {
    const card = datasetCard(
      intl,
      {
        ...facts,
        effort: {
          visits: 12,
          readers: 2,
          median: 90_000,
          tasks: [
            { name: "Grade", visits: 12, readers: 2, median: 90_000, edits: 30, strokes: 0 },
            { name: "Liver | mask", visits: 3, readers: 1, median: null, edits: 0, strokes: 41 },
          ],
        },
      },
      Date.UTC(2026, 9, 26),
    );
    expect(card).toContain(
      "## Annotation effort\n\n| Task | Item visits | Readers | Median active time per visit | Edits | Mask strokes |\n| --- | ---: | ---: | ---: | ---: | ---: |\n| Grade | 12 | 2 | 1.5 min | 30 | 0 |\n| Liver \\| mask | 3 | 1 |  | 0 | 41 |",
    );
    // The paragraph still says it in one sentence.
    expect(card).toContain("12 item visits by 2 readers");
  });
});
