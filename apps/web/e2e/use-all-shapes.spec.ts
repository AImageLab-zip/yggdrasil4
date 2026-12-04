/**
 * "Use all" on a shape task: a processor proposed two boxes on a CT (an imported dataset's
 * outlines, say). While annotating, the task panel offers "Use all from Detector 1.0.0 (2)",
 * which takes both over at once as the reader's own shapes (`derivedFrom` naming each), in one
 * undo step; each proposal's own "Use" is then disabled, and the proposals stay as they were.
 */
import { expect, test } from "@playwright/test";
import { type Place, unlockInPlace, watchErrors } from "./autosave.ts";
import { FreshProject } from "./fresh.ts";
import { annotating, expectSynced, signInWithOtp, unlockWithDeviceKey } from "./helpers.ts";
import { openSeries, uploadPhantom, volumeLoaded } from "./phantom.ts";
import { enableViewerHooks, LOCAL_SERVICES_ARGS } from "./viewer.ts";

const BOX = "ygg.geometry.box@1";

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "ct",
      plugin: "ygg.volume@1",
      name: "CT",
      formats: ["dicom"],
      deid: { profile: "ps3.15-basic", options: ["clean-descriptors"] },
      layout: "mpr",
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [
    {
      id: "extent",
      name: "Extent",
      type: BOX,
      level: "series",
      modality: "ct",
      config: { labels: [{ id: "lesion", name: "Lesion", color: "#E5484D" }] },
    },
  ],
  processors: [
    {
      id: "detector",
      trigger: "manual",
      access: "per-job",
      outputs: [{ output: "lesions", task: "extent" }],
    },
  ],
});

const DESCRIPTOR = {
  id: "ygg.detector",
  version: "1.0.0",
  name: "Detector",
  inputs: { level: "series", modalities: ["ygg.volume@1"] },
  outputs: [{ id: "lesions", type: BOX, labels: ["lesion"] }],
  triggers: ["manual"],
  access: "per-job",
};

const box = (min: number[], max: number[]) => ({
  space: "voxel",
  frameOfReference: "series",
  geometry: { type: "Box", min, max },
});

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });

test("Use all takes a processor's whole shape set over at once", async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  const errors = watchErrors(context);
  const { project } = await FreshProject.createActive("use-all-shapes", MANIFEST, ["Modena"]);
  await project.registerProcessor("detector", DESCRIPTOR);
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await uploadPhantom(page, project, testInfo, "ALL-001");
  await page.goto("/");
  await unlockWithDeviceKey(page, project.admin.device);
  const seriesId = await openSeries(page, project);
  // One job writes both, as an importer writes an image's outlines (a later run would replace them).
  const proposals = await project.proposeAnswers(
    testInfo.outputPath("proposals.json"),
    "extent@1",
    BOX,
    { kind: "series", id: seriesId },
    [box([8, 8, 14], [20, 20, 18]), box([40, 40, 14], [52, 52, 18])].map((selector) => ({
      body: { label: "lesion" },
      selector,
    })),
  );

  const place: Place = {
    account: project.admin,
    path: annotating(`/projects/${project.id}/workspace?item=${seriesId}`),
    ready: async (ready) => {
      await volumeLoaded(ready);
      await expect(ready.locator('[data-guide="task-extent"]')).toBeVisible({ timeout: 30_000 });
    },
  };
  await page.addInitScript(enableViewerHooks);
  await page.goto(place.path);
  await unlockInPlace(page, place);

  const task = page.locator('[data-guide="task-extent"]');
  await expect(task.locator('[data-guide="proposal"]')).toHaveCount(2);
  const useAll = task.locator('[data-guide="proposals-adopt-all"]');
  await expect(useAll).toHaveCount(1);
  await expect(useAll).toHaveAccessibleName("Use all from Detector 1.0.0 (2)");
  await useAll.click();

  // Both taken over: each card says so, its "Use" disabled, and "Use all" is gone.
  await expect(task.locator('[data-guide="proposal-taken"]')).toHaveCount(2);
  for (const adopt of await task.locator('[data-guide="proposal-adopt"]').all()) {
    await expect(adopt).toBeDisabled();
  }
  await expect(useAll).toHaveCount(0);
  await expect(task.locator('[data-guide="shape-count"]')).toContainText("2 shapes");
  await expectSynced(page);

  const mine = async () =>
    (await project.annotationsOf({ task: "extent" })).filter(
      ({ row }) => row.deletedAt === null && row.provenance.actor.kind === "user",
    );
  await expect.poll(async () => (await mine()).length, { timeout: 30_000 }).toBe(2);
  const derived = (await mine()).flatMap(({ row }) => row.provenance.derivedFrom ?? []).sort();
  expect(derived).toEqual([...proposals].sort());
  // The proposals stay the processor's, unchanged.
  const theirs = (await project.annotationsOf({ task: "extent" })).filter(
    ({ row }) => row.provenance.actor.kind === "processor",
  );
  expect(theirs.map(({ row }) => row.id).sort()).toEqual([...proposals].sort());
  expect(errors).toEqual([]);
});
