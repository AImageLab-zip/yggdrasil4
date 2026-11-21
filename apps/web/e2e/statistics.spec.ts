/**
 * The statistics page: a patient-level single choice asks for two readers; two annotators
 * grade three patients (low/low, high/high, high/low). The admin's statistics page shows the
 * dataset's figures with label prevalence, annotated items by site and a split for training; the
 * agreement between annotators (Fleiss' kappa 0.33 over 3 items) and the task's progress, with
 * Cohen's kappa for the pair (0.40) and each annotator's figures behind Details; and the item
 * they disagree on as a hard example linked to the workspace. Charts have a table view, the
 * annotator filter narrows the figures, and axe passes. A second test: the methods paragraph
 * states the design and the agreement; after a snapshot is sealed and an answer revised, the
 * figures as they stand change while the snapshot's, chosen as the page's data, stay as frozen.
 * A third: with known answers and confidence ratings and a process log, the human–AI section
 * measures each reader against the known answers and by confidence, and the annotation effort
 * gives each annotator's visits and active time. A fourth: an annotator's real annotation-mode
 * session gives them their own effort, and only theirs, while the admin's page has everyone's.
 * A fifth, with real masks: the readers' bodies and the processor's (counted by the SDK) carry
 * voxel counts, so every volume shows before Compare masks; Compare masks then gives each
 * reader's Dice against the known answer and the Dice of a reading with the proposal it took.
 */
import { expect, type Page, test } from "@playwright/test";
import { writeLabelmap } from "../../../packages/cornerstone/src/labelmapFile.ts";
import { expectNoViolations } from "./axe.ts";
import { Account, FreshProject } from "./fresh.ts";
import {
  annotating,
  expectSynced,
  signInWithOtp,
  uniqueEmail,
  unlockHere,
  unlockWithDeviceKey,
} from "./helpers.ts";

/** Opens a tab of the statistics page. */
async function openTab(page: Page, tab: "dataset" | "labels" | "agreement" | "effort" | "methods") {
  await page.locator(`[data-guide="stats-tab-${tab}"]`).click();
}

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "ct",
      plugin: "ygg.volume@1",
      name: "CT",
      formats: ["dicom"],
      deid: { profile: "ps3.15-basic", options: [] },
      layout: "mpr",
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [
    {
      id: "grade",
      name: "Grade",
      type: "ygg.classification.single@1",
      level: "patient",
      required: true,
      readers: 2,
      config: {
        options: [
          { id: "low", name: "Low" },
          { id: "high", name: "High" },
        ],
      },
    },
  ],
});

test("the statistics page shows the agreement of two annotators", async ({ page }) => {
  test.setTimeout(180_000);
  const { project, sites } = await FreshProject.createActive("stats", MANIFEST, ["Modena"]);
  const site = sites.get("Modena") ?? "";
  const first = await Account.create(uniqueEmail("stats-1"));
  const second = await Account.create(uniqueEmail("stats-2"));
  await project.admit(first, "annotator");
  await project.admit(second, "annotator");
  const grades = [
    ["STAT-001", "low", "low"],
    ["STAT-002", "high", "high"],
    ["STAT-003", "high", "low"],
  ] as const;
  for (const [pseudonym, a, b] of grades) {
    const { patient } = await project.createSeries(
      site,
      pseudonym,
      "ct",
      "ygg.volume@1",
      undefined,
      {
        study: { timepoint: "baseline" },
      },
    );
    const target = { kind: "patient", id: patient } as const;
    const type = "ygg.classification.single@1";
    await project.annotate("grade@1", type, target, { body: { choice: a } }, [], first);
    await project.annotate("grade@1", type, target, { body: { choice: b } }, [], second);
  }

  page.on("pageerror", (error) => {
    throw error;
  });
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(`/projects/${project.id}`);
  await page.locator('[data-guide="project-statistics"]').click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/statistics$`));

  // The dataset: three patients, studies and series, by site, modality and timepoint.
  const dataset = page.locator('[data-guide="stats-dataset"]');
  await expect(dataset).toBeVisible({ timeout: 60_000 });
  await expect(dataset.getByText("Patients", { exact: true }).first()).toBeVisible();
  await expect(page.locator('[data-guide="stats-bySite"]').getByText("Modena")).toBeVisible();
  await page
    .locator('[data-guide="stats-bySite"]')
    .getByRole("button", { name: "Show as table" })
    .click();
  const siteTable = page.getByRole("grid", { name: "Patients by site" });
  await expect(siteTable.getByRole("row", { name: /Modena/ })).toContainText("3");

  // Labels: low and high each on two of the three patients; every patient annotated; a split.
  await openTab(page, "labels");
  // Three items: the shares are marked as too few to rely on, and shown as a table on demand.
  const labels = page.locator('[data-guide="stats-prevalence"]');
  await expect(labels.locator('[data-guide="stats-prevalence-few"]')).toBeVisible();
  await labels.getByRole("button", { name: "Show as table" }).click();
  const prevalence = page.getByRole("grid", { name: "Label prevalence: Grade" });
  await expect(prevalence.getByRole("row", { name: /High/ })).toContainText("67%");
  const coverage = page.getByRole("grid", { name: "Annotated items by site" });
  await expect(coverage.getByRole("row", { name: /Modena/ })).toContainText("3 / 3");
  const split = page.getByRole("grid", { name: "Split for training" });
  await expect(split.getByRole("row", { name: /Training/ })).toContainText("2");

  // Agreement between annotators: Fleiss' kappa 0.33 over 3 items, at a glance.
  await openTab(page, "agreement");
  const summary = page.getByRole("grid", { name: "Agreement between readers" });
  await expect(summary.getByRole("row", { name: /Grade/ })).toContainText("Fleiss' kappa");
  await expect(summary.getByRole("row", { name: /Grade/ })).toContainText("0.33");

  // The task: done 3 of 3; behind Details, the group's figures and the pair's Cohen's kappa 0.40.
  const task = page.locator('[data-guide="stats-task"]');
  await expect(task.locator('[data-guide="stats-task-progress"]')).toContainText("3 of 3");
  await task.locator('[data-guide="stats-details"] summary').click();
  const group = task.getByRole("grid", { name: "Agreement: Grade" });
  await expect(group.getByRole("row", { name: /Fleiss' kappa/ })).toContainText("0.33");
  await expect(group.getByRole("row", { name: /Fleiss' kappa/ })).toContainText("3");
  const pairs = task.getByRole("grid", { name: "Pairs of readers: Grade" });
  const pair = pairs.getByRole("row").nth(1);
  await expect(pair).toContainText(first.email);
  await expect(pair).toContainText(second.email);
  await expect(pair).toContainText("0.40");
  await expect(pair).toContainText("67%");
  const readers = task.getByRole("grid", { name: "Readers: Grade", exact: true });
  await expect(readers.getByRole("row")).toHaveCount(3);

  // The hard example: the patient graded high and low, half and half, linked to the workspace.
  await openTab(page, "labels");
  const hard = page.getByRole("grid", { name: "Hard examples: Grade" });
  await expect(hard.getByRole("row")).toHaveCount(2);
  await expect(hard.getByRole("row").nth(1)).toContainText("STAT-003");
  await expect(hard.getByRole("row").nth(1)).toContainText("High 50%");
  await expect(hard.getByRole("link", { name: "STAT-003" })).toHaveAttribute(
    "href",
    new RegExp(`/projects/${project.id}/workspace\\?item=`),
  );
  await expectNoViolations(page);

  // The annotator filter keeps that annotator's own figures and the pairs they are in.
  await openTab(page, "agreement");
  await page
    .getByRole("button", { name: /Reader/ })
    .first()
    .click();
  await page.getByRole("option", { name: second.email }).click();
  await expect(readers.getByRole("row")).toHaveCount(2);
  await expect(readers).toContainText(second.email);
  await expect(readers).not.toContainText(first.email);
  await expectNoViolations(page);
});

test("the methods paragraph, on the annotations or on a sealed snapshot", async ({ page }) => {
  test.setTimeout(240_000);
  const { project, sites } = await FreshProject.createActive("methods", MANIFEST, ["Modena"]);
  const site = sites.get("Modena") ?? "";
  const first = await Account.create(uniqueEmail("methods-1"));
  const second = await Account.create(uniqueEmail("methods-2"));
  await project.admit(first, "annotator");
  await project.admit(second, "annotator");
  const type = "ygg.classification.single@1";
  let revisable: { id: string; target: { kind: "patient"; id: string } } | undefined;
  for (const [pseudonym, a, b] of [
    ["METH-001", "low", "low"],
    ["METH-002", "high", "high"],
    ["METH-003", "high", "low"],
  ] as const) {
    const { patient, series } = await project.createSeries(
      site,
      pseudonym,
      "ct",
      "ygg.volume@1",
      undefined,
      { study: { timepoint: "baseline" } },
    );
    await project.uploadAsset(series, new TextEncoder().encode(`original of ${pseudonym}`));
    const target = { kind: "patient", id: patient } as const;
    const id = await project.annotate("grade@1", type, target, { body: { choice: a } }, [], first);
    await project.annotate("grade@1", type, target, { body: { choice: b } }, [], second);
    if (a !== b) revisable = { id, target };
  }

  page.on("pageerror", (error) => {
    throw error;
  });
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  const statistics = `/projects/${project.id}/statistics`;
  const summary = page.getByRole("grid", { name: "Agreement between readers" });
  const methods = page.locator('[data-guide="stats-methods-text"]');

  await test.step("the paragraph states the design and the agreement", async () => {
    await page.goto(`${statistics}?tab=agreement`);
    await expect(summary.getByRole("row", { name: /Grade/ })).toContainText("0.33", {
      timeout: 60_000,
    });
    await openTab(page, "methods");
    await expect(methods).toContainText("from the annotations as they stood then");
    await expect(methods).toContainText(
      "Grade was annotated per patient: the first 2 readers to open an item read it.",
    );
    await expect(methods).toContainText("2 readers took part.");
    await expect(methods).toContainText("Readings were independent");
    // Three items: too few to report the kappa as a result.
    await expect(methods).toContainText("Agreement between readers was not estimated (3 items).");
    await expect(page.locator('[data-guide="stats-card"]')).toBeVisible();
    await expectNoViolations(page);
  });

  await test.step("seal snapshot v1.0, then revise the answer they disagreed on", async () => {
    await page.goto(`/projects/${project.id}/releases?view=snapshots`);
    await page.locator('[data-guide="snapshots-new"]').getByLabel("Name").fill("v1.0");
    await page.locator('[data-guide="snapshots-make"]').click();
    await expect(page.locator('[data-guide="snapshots-made"]')).toContainText(
      "Snapshot v1.0 sealed",
      { timeout: 60_000 },
    );
    if (!revisable) throw new Error("no disagreement to revise");
    await project.revise(
      revisable.id,
      "grade@1",
      revisable.target,
      { body: { choice: "low" } },
      2,
      first,
    );
  });

  await test.step("the figures as they stand change; the snapshot's stay", async () => {
    await page.goto(`${statistics}?tab=agreement`);
    await expect(summary.getByRole("row", { name: /Grade/ })).toContainText("1.00", {
      timeout: 60_000,
    });
    await page.locator('[data-guide="stats-source"]').getByRole("button").click();
    await page.getByRole("option", { name: /Snapshot v1\.0/ }).click();
    await expect(summary.getByRole("row", { name: /Grade/ })).toContainText("0.33", {
      timeout: 60_000,
    });
    await openTab(page, "methods");
    await expect(methods).toContainText("from the dataset snapshot v1.0, sealed on");
    await expect(methods).toContainText("was not estimated (3 items)");
    await expectNoViolations(page);
  });
});

const RESEARCH = JSON.stringify({
  ...JSON.parse(MANIFEST),
  tasks: [
    { ...JSON.parse(MANIFEST).tasks[0], knownAnswers: true },
    {
      id: "grade-confidence",
      name: "Confidence: Grade",
      type: "ygg.classification.ordinal@1",
      level: "patient",
      confidenceOf: "grade",
      config: {
        scale: [
          { id: "1", name: "Unsure" },
          { id: "2", name: "Sure" },
        ],
      },
    },
  ],
});

test("known answers, confidence and the process log give the research sections", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { project, sites } = await FreshProject.createActive("stats-ai", RESEARCH, ["Modena"]);
  const site = sites.get("Modena") ?? "";
  const first = await Account.create(uniqueEmail("stats-ai-1"));
  const second = await Account.create(uniqueEmail("stats-ai-2"));
  await project.admit(first, "annotator");
  await project.admit(second, "annotator");
  // Known answers high, high, low: the first reader gives them all, the second one of three.
  const grades = [
    ["AI-001", "high", "high", "high"],
    ["AI-002", "high", "low", "high"],
    ["AI-003", "low", "high", "low"],
  ] as const;
  const type = "ygg.classification.single@1";
  const ordinal = "ygg.classification.ordinal@1";
  const patients: string[] = [];
  for (const [pseudonym, a, b, known] of grades) {
    const { patient } = await project.createSeries(site, pseudonym, "ct", "ygg.volume@1");
    patients.push(patient);
    const target = { kind: "patient", id: patient } as const;
    await project.annotate("grade@1", type, target, { body: { choice: a } }, [], first);
    await project.annotate("grade@1", type, target, { body: { choice: b } }, [], second);
    await project.annotate("grade@1", type, target, { body: { choice: known } });
    // The second reader is sure of the first item only.
    await project.annotate(
      "grade-confidence@1",
      ordinal,
      target,
      { body: { level: pseudonym === "AI-001" ? "2" : "1" } },
      [],
      second,
    );
  }
  // The first reader's process log: two item visits, of one and three minutes.
  const at = (minute: number) => new Date(Date.UTC(2026, 9, 1, 9, minute)).toISOString();
  await project.logSession(first, [
    { at: at(0), type: "item-open", item: { patient: patients[0] } },
    { at: at(0), type: "edit", item: { patient: patients[0] }, task: "grade", action: "add" },
    {
      at: at(1),
      type: "summary",
      item: { patient: patients[0] },
      activeMs: 60_000,
      counts: { edit: 1 },
    },
    {
      at: at(4),
      type: "summary",
      item: { patient: patients[1] },
      activeMs: 180_000,
      counts: { edit: 2, undo: 1 },
    },
  ]);

  page.on("pageerror", (error) => {
    throw error;
  });
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(`/projects/${project.id}/statistics?tab=agreement`);

  // Human–AI: each reader against the three known answers, and by the second reader's confidence.
  const humanAi = page.locator('[data-guide="stats-human-ai"]');
  await expect(humanAi).toBeVisible({ timeout: 60_000 });
  const known = humanAi.getByRole("grid", { name: /Readers against known answers \(3 items\)/ });
  await expect(known.getByRole("row", { name: new RegExp(first.email) })).toContainText(
    "Cohen's kappa 1.00 (3 items)",
  );
  await expect(known.getByRole("row", { name: new RegExp(second.email) })).toBeVisible();
  const byConfidence = humanAi.getByRole("grid", { name: "By self-rated confidence: Grade" });
  await expect(byConfidence.getByRole("row", { name: /Sure/ })).toContainText("100%");
  await expect(byConfidence.getByRole("row", { name: /Unsure/ })).toContainText("0%");
  // The known answers are no reader: the agreement between annotators has two.
  const pairs = page.locator('[data-guide="stats-task"]');
  await pairs.locator('[data-guide="stats-details"] summary').click();
  await expect(
    pairs.getByRole("grid", { name: "Readers: Grade", exact: true }).getByRole("row"),
  ).toHaveCount(3);

  // The effort: the first reader's two visits, four minutes active, one undo.
  await openTab(page, "effort");
  const effort = page.locator('[data-guide="stats-effort"]');
  await expect(effort).toBeVisible({ timeout: 60_000 });
  const byAnnotator = effort.getByRole("grid", { name: "Effort by reader" });
  const row = byAnnotator.getByRole("row", { name: new RegExp(first.email) });
  await expect(row).toContainText("4 min");
  await expect(row).toContainText("2 min");
  await expect(effort.getByRole("grid", { name: "Effort by task" })).toContainText("Grade");
  await expectNoViolations(page);
});

test("an annotator sees their own effort from a real session, and only theirs", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { project, sites } = await FreshProject.createActive("stats-own", MANIFEST, ["Modena"]);
  const site = sites.get("Modena") ?? "";
  const reader = await Account.create(uniqueEmail("stats-own"));
  await project.admit(reader, "annotator");
  const { patient } = await project.createSeries(site, "OWN-001", "ct", "ygg.volume@1");
  // The admin's own session, sealed as a client seals it: never shown to the annotator.
  const at = new Date(Date.UTC(2026, 9, 1, 9, 0)).toISOString();
  await project.logSession(project.admin, [
    { at, type: "summary", item: { patient }, activeMs: 600_000, counts: { edit: 7 } },
  ]);

  page.on("pageerror", (error) => {
    throw error;
  });
  await signInWithOtp(page, reader.email);
  await unlockWithDeviceKey(page, reader.device);

  await test.step("the annotator answers in annotation mode and leaves it", async () => {
    await page.goto(annotating(`/projects/${project.id}/workspace?item=${patient}`));
    await unlockHere(page);
    const grade = page.locator('[data-guide="task-grade"]');
    await expect(grade).toBeVisible({ timeout: 30_000 });
    await grade.getByText("Low", { exact: true }).click();
    await expectSynced(page);
    await page.locator('[data-guide="view-mode"]').click();
    await expect(page.locator('[data-guide="workspace"][data-annotating]')).toHaveCount(0);
    // The session's log reaches the server once it ends.
    await expect
      .poll(
        async () => {
          const { data } = await project.admin.session.api.GET(
            "/v1/projects/{project_id}/annotation-log",
            { params: { path: { project_id: project.id } } },
          );
          return (data?.batches ?? []).filter((batch) => batch.userId === reader.userId).length;
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
  });

  await test.step("their statistics page shows their effort alone", async () => {
    await page.goto(`/projects/${project.id}/statistics?tab=effort`);
    const effort = page.locator('[data-guide="stats-effort"]');
    await expect(effort).toBeVisible({ timeout: 60_000 });
    await expect(effort.getByRole("heading", { name: "Your annotation effort" })).toBeVisible();
    const rows = effort.getByRole("grid", { name: "Effort by reader" }).getByRole("row");
    // The header and the annotator's own row: the admin's ten minutes are not there.
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toContainText("You");
    await expect(effort).not.toContainText("10 min");
    await expect(effort.getByRole("grid", { name: "Effort by task" })).toContainText("Grade");
    // Their effort is no project's figure: the methods paragraph leaves it out.
    await openTab(page, "methods");
    await expect(page.locator('[data-guide="stats-methods-text"]')).not.toContainText(
      "process log",
    );
    await expectNoViolations(page);
  });

  await test.step("the admin's page has everyone's effort", async () => {
    const admin = await (await page.context().browser()?.newContext())?.newPage();
    if (!admin) throw new Error("no browser");
    await signInWithOtp(admin, project.admin.email);
    await unlockWithDeviceKey(admin, project.admin.device);
    await admin.goto(`/projects/${project.id}/statistics?tab=effort`);
    const effort = admin.locator('[data-guide="stats-effort"]');
    await expect(effort).toBeVisible({ timeout: 60_000 });
    await expect(effort.getByRole("heading", { name: "Annotation effort" })).toBeVisible();
    const byAnnotator = effort.getByRole("grid", { name: "Effort by reader" });
    await expect(byAnnotator.getByRole("row")).toHaveCount(3);
    await expect(byAnnotator.getByRole("row", { name: new RegExp(reader.email) })).toBeVisible();
    await admin.context().close();
  });
});

const LABELMAP = "ygg.segmentation.labelmap@1";

const MASKS = JSON.stringify({
  ...JSON.parse(MANIFEST),
  tasks: [
    {
      id: "organ",
      name: "Organ",
      type: LABELMAP,
      level: "series",
      modality: "ct",
      required: true,
      readers: 2,
      knownAnswers: true,
      config: { labels: [{ id: "liver", name: "Liver", color: "#30A46C" }] },
    },
  ],
  processors: [
    {
      id: "segmenter",
      trigger: "manual",
      access: "per-job",
      outputs: [{ output: "organ", task: "organ" }],
    },
  ],
});

const SEGMENTER = {
  id: "ygg.segmenter",
  version: "1.0.0",
  name: "Segmenter",
  inputs: { level: "series", modalities: ["ygg.volume@1"] },
  outputs: [{ id: "organ", type: LABELMAP, labels: ["liver"] }],
  triggers: ["manual"],
  access: "per-job",
};

/** A 4 × 4 × 2 volume of 1 × 1 × 2 mm voxels: 2 mm³ each. */
const GEOMETRY = {
  dimensions: [4, 4, 2] as [number, number, number],
  spacing: [1, 1, 2] as [number, number, number],
  origin: [0, 0, 0] as [number, number, number],
  direction: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ] as [[number, number, number], [number, number, number], [number, number, number]],
};

/** A liver mask (value 1) on voxels `from` to `to` (exclusive), in file order. */
const liver = (from: number, to: number) => {
  const voxels = new Uint8Array(32);
  voxels.fill(1, from, to);
  return writeLabelmap({ geometry: GEOMETRY, voxels });
};

test("mask volumes from voxel counts, and Dice once Compare masks has read the masks", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { project, sites } = await FreshProject.createActive("stats-masks", MASKS, ["Modena"]);
  await project.registerProcessor("segmenter", SEGMENTER);
  const site = sites.get("Modena") ?? "";
  const first = await Account.create(uniqueEmail("stats-masks-1"));
  const second = await Account.create(uniqueEmail("stats-masks-2"));
  await project.admit(first, "annotator");
  await project.admit(second, "annotator");
  const { series } = await project.createSeries(site, "MASK-001", "ct", "ygg.volume@1", undefined, {
    series: { geometry: GEOMETRY },
  });
  const target = { kind: "series", id: series } as const;
  // The processor's proposal, voxels 0–9: the SDK counts its 10 voxels into the body.
  const proposal = await project.proposeMask(
    test.info().outputPath("proposal.json"),
    "organ@1",
    series,
    await liver(0, 10),
    [[1, "liver"]],
  );
  const mask = async (from: number, to: number, by: Account, derivedFrom: string[] = []) => {
    const asset = await project.uploadAsset(
      series,
      await liver(from, to),
      { kind: "asset", format: "nifti", mediaType: "application/gzip" },
      "derived",
    );
    const payload = {
      body: {
        mask: { asset, encoding: "nifti+gzip" },
        segments: [{ value: 1, label: "liver", voxels: to - from }],
      },
      selector: { space: "voxel", frameOfReference: "series" },
    };
    await project.annotate("organ@1", LABELMAP, target, payload, [asset], by, "submitted", [
      ...derivedFrom,
    ]);
  };
  // The first reader took the proposal and kept voxels 0–7 (Dice 16/18 with it); the second
  // painted 8–15; the known answer is 2–9: Dice 12/16 and 4/16.
  await mask(0, 8, first, [proposal.annotationId]);
  await mask(8, 16, second);
  await mask(2, 10, project.admin);

  page.on("pageerror", (error) => {
    throw error;
  });
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(`/projects/${project.id}/statistics?tab=labels`);

  await test.step("every volume shows from the counts, before Compare masks", async () => {
    const extents = page.getByRole("grid", { name: "Extent per label: Organ" });
    await expect(extents).toBeVisible({ timeout: 60_000 });
    // The two readers' 16 mm³ and the processor's 20 mm³.
    const row = extents.getByRole("row", { name: /Liver/ });
    await expect(row).toContainText("3");
    await expect(row).toContainText("16");
    await expect(row).toContainText("20");
    await expect(row).toContainText("mm³");
    await openTab(page, "agreement");
    const known = page.getByRole("grid", { name: /Readers against known answers/ });
    await expect(known).toHaveCount(0);
  });

  await test.step("Compare masks gives the Dice against the known answer and the proposal", async () => {
    await page
      .locator('[data-guide="stats-masks"]')
      .getByRole("button", { name: "Compare masks" })
      .click();
    const humanAi = page.locator('[data-guide="stats-human-ai"]');
    const known = humanAi.getByRole("grid", { name: /Readers against known answers \(1 item\)/ });
    await expect(known.getByRole("row", { name: new RegExp(first.email) })).toContainText("0.75", {
      timeout: 60_000,
    });
    await expect(known.getByRole("row", { name: new RegExp(second.email) })).toContainText("0.25");
    const adoption = humanAi.getByRole("grid", { name: "AI proposals taken: Organ" });
    await expect(adoption.getByRole("row").nth(1)).toContainText("0.89");
    // The volumes are as they were: masks with counts are not measured twice.
    await openTab(page, "labels");
    const row = page.getByRole("grid", { name: "Extent per label: Organ" }).getByRole("row", {
      name: /Liver/,
    });
    await expect(row).toContainText("3");
    await expectNoViolations(page);
  });
});
