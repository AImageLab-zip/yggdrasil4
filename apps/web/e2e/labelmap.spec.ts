/**
 * Labelmap segmentation (WP-28), on the orientation phantom uploaded through the real ingest and
 * shown in MPR under the strict Content Security Policy:
 *
 * - the threshold brush paints the right marker on the axial slice through its centre; undo and
 *   redo; the mask saves as an encrypted NIfTI asset whose voxels, read back from Node by the
 *   NIfTI rules any processor uses, are exactly the marker's voxels of the DICOM series;
 * - after a reload the mask is shown where it was painted;
 * - a processor proposal (written and signed as the registered processor does) can be shown,
 *   taken as the start of the reader's own mask (`derivedFrom`), and rejected or accepted in
 *   review mode.
 */
import { writeFileSync } from "node:fs";
import { constants, createGzip } from "node:zlib";
import { expect, type Page, test } from "@playwright/test";
import { indexToWorld } from "../../../packages/cornerstone/src/geometry.ts";
import { labelmapNifti, writeLabelmap } from "../../../packages/cornerstone/src/labelmapFile.ts";
import { readVolumeFile } from "../../../packages/cornerstone/src/volumeFile.ts";
import {
  newUid,
  ORIENTATION_PHANTOM,
  orientationCt,
  orientationPhantomValue,
} from "../../../scripts/seed/synthetic.ts";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockWithRecoveryCode } from "./helpers.ts";
import {
  enableViewerHooks,
  instrumentPlaintext,
  LOCAL_SERVICES_ARGS,
  leaks,
  strictCsp,
  volumeHook,
} from "./viewer.ts";

const LABELMAP = "ygg.segmentation.labelmap@1";

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "ct",
      plugin: "ygg.volume@1",
      name: "CT",
      formats: ["dicom"],
      // Cleaned descriptions stay, so the worklist names the series.
      deid: { profile: "ps3.15-basic", options: ["clean-descriptors"] },
      layout: "mpr",
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [
    {
      id: "tumour",
      name: "Tumour",
      type: LABELMAP,
      level: "series",
      modality: "ct",
      config: {
        labels: [
          { id: "core", name: "Core", color: "#E5484D" },
          { id: "edema", name: "Edema", color: "#0091FF" },
        ],
      },
    },
    {
      id: "organ",
      name: "Organ",
      type: LABELMAP,
      level: "series",
      modality: "ct",
      config: { labels: [{ id: "lung", name: "Lung", color: "#30A46C" }] },
    },
  ],
  // The processor whose proposals the test writes (`FreshProject.propose`, signed as it).
  processors: [
    {
      id: "threshold",
      trigger: "manual",
      access: "per-job",
      outputs: [
        { output: "organ", task: "organ" },
        { output: "tumour", task: "tumour" },
      ],
    },
  ],
});

const DESCRIPTOR = {
  id: "ygg.threshold",
  version: "1.0.0",
  name: "Threshold",
  inputs: { level: "series", modalities: ["ygg.volume@1"] },
  outputs: [
    { id: "organ", type: LABELMAP, labels: ["lung"] },
    { id: "tumour", type: LABELMAP, labels: ["core"] },
  ],
  triggers: ["manual"],
  access: "per-job",
};

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });

/** Where the dev Garage serves the presigned URLs (deploy/dev.env). */
const STORAGE_ORIGIN = "http://127.0.0.1:3900";

type Point3 = [number, number, number];

/** The right marker's centre and a body point beside it, on the axial slice z = 0. */
const RIGHT: Point3 = [-35, 0, 0];
const BESIDE: Point3 = [-35, 14, 0];
const ANTERIOR: Point3 = [0, -35, 0];

/** A NIfTI labelmap's voxels with their LPS positions (§4 rules, as a processor reads it). */
async function maskVoxels(file: Uint8Array) {
  const { geometry, scalars } = await readVolumeFile(file, "nifti");
  const [I, J] = geometry.dimensions;
  const voxels: { value: number; world: Point3; index: Point3 }[] = [];
  scalars.forEach((value, n) => {
    if (value === 0) return;
    const index: Point3 = [n % I, Math.floor(n / I) % J, Math.floor(n / (I * J))];
    voxels.push({ value, index, world: indexToWorld(geometry, index) as Point3 });
  });
  return { geometry, scalars, voxels };
}

/**
 * A gzip bomb shaped as a mask of `geometry`: its NIfTI header, then 1 GiB of zeros, about 1 MiB
 * compressed (review finding L4: 1 MB inflating to 1 GiB crashed reviewers' tabs).
 */
async function bombMask(geometry: Parameters<typeof labelmapNifti>[0]["geometry"]) {
  const [I, J, K] = geometry.dimensions;
  const header = labelmapNifti({ geometry, voxels: new Uint8Array(I * J * K) });
  const gzip = createGzip({ level: constants.Z_BEST_COMPRESSION });
  const parts: Buffer[] = [];
  gzip.on("data", (part: Buffer) => parts.push(part));
  const done = new Promise((resolve, reject) => gzip.on("end", resolve).on("error", reject));
  gzip.write(header);
  const zeros = Buffer.alloc(16 * 1024 * 1024);
  for (let i = 0; i < 64; i++) {
    if (!gzip.write(zeros)) await new Promise((resolve) => gzip.once("drain", resolve));
  }
  gzip.end();
  await done;
  return new Uint8Array(Buffer.concat(parts));
}

/** Unlocks the keys again after a reload of the workspace (which stays on screen). */
async function unlockAgain(page: Page, project: FreshProject): Promise<void> {
  await page.getByRole("textbox", { name: "Recovery code" }).fill(project.admin.recoveryCode);
  await page.getByRole("button", { name: "Unlock with recovery code" }).click();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.locator('[data-guide="volume-viewer"]')).toHaveAttribute(
    "data-loaded",
    "true",
    { timeout: 30_000 },
  );
}

/** Opens the workspace's only series and waits for every slice. */
async function openSeries(page: Page, project: FreshProject): Promise<string> {
  await page.getByRole("link", { name: project.title }).click();
  await page.locator('[data-guide="project-workspace"]').click();
  await expect(page.locator('[data-guide="worklist-tree"]')).toBeVisible();
  for (const kind of ["patient", "study"]) {
    const collapsed = page.locator(`[data-guide="worklist-${kind}"][aria-expanded="false"]`);
    while ((await collapsed.count()) > 0) await collapsed.first().getByRole("button").click();
  }
  await page.locator('[data-guide="worklist-series"]').first().click();
  await expect(page.locator('[data-guide="volume-viewer"]')).toHaveAttribute(
    "data-loaded",
    "true",
    {
      timeout: 30_000,
    },
  );
  return new URL(page.url()).searchParams.get("item") ?? "";
}

/** Moves the axial plane to z = 0 with a crosshair click in the coronal view. */
async function axialThroughCentre(page: Page, id: string) {
  const hook = volumeHook(page, id);
  const target: Point3 = [10, (await hook.focalPoint("coronal"))[1], 0];
  const [x, y] = await hook.clientPoint("coronal", target);
  await page.mouse.move(x - 5, y - 5);
  await page.mouse.click(x, y);
  await expect.poll(async () => (await hook.focalPoint("axial"))[2]).toBeCloseTo(0, 1);
}

/** The labelmap layer's colour and opacity at a point of the axial view, once drawn. */
async function maskAt(page: Page, id: string, world: Point3) {
  const hook = volumeHook(page, id);
  await hook.render();
  // The layer draws on the next animation frame.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));
  return hook.labelmapSample("axial", world);
}

test("labelmaps: paint, save, reload, and a processor proposal", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    const signedOut = message.text().includes("status of 401 (Unauthorized)");
    if (message.type() === "error" && !signedOut) errors.push(message.text());
  });
  await page.addInitScript(instrumentPlaintext);
  await page.addInitScript(enableViewerHooks);
  await strictCsp(page, STORAGE_ORIGIN);

  const { project } = await FreshProject.createActive("labelmap", MANIFEST, ["Modena"]);
  await project.registerProcessor("threshold", DESCRIPTOR);
  const files = orientationCt("Doe^Jane", "axial", {
    patientId: "MRN-91",
    // Clean Descriptors scrubs the patient's name from it; the review screen shows what stays.
    description: "PHANTOM Doe",
    studyUid: newUid(),
  }).files;
  const paths = files.map((bytes, i) => {
    const path = testInfo.outputPath(`phantom-${i}.dcm`);
    writeFileSync(path, bytes);
    return path;
  });

  await test.step("upload the phantom through the real ingest", async () => {
    await signInWithOtp(page, project.admin.email);
    await unlockWithRecoveryCode(page, project.admin.recoveryCode);
    await page.getByRole("link", { name: project.title }).click();
    await page.locator('[data-guide="project-upload"]').click();
    const chooser = page.waitForEvent("filechooser");
    await page.locator('[data-guide="upload-choose-files"]').click();
    await (await chooser).setFiles(paths);
    await expect(page.locator('[data-guide="upload-scan"]')).toContainText(`${files.length} files`);
    await page
      .locator('[data-guide="upload-patient"]')
      .getByRole("textbox", { name: "Pseudonym" })
      .fill("SEG-001");
    const status = page.locator('[data-guide="upload-status"]');
    await page.locator('[data-guide="upload-review"]').click();
    await expect(status).toHaveAttribute("data-phase", "review");
    const reviewed = page.locator('[data-guide="upload-review-series"]');
    await expect(reviewed.and(page.locator('[data-state="running"]'))).toHaveCount(0, {
      timeout: 60_000,
    });
    await expect(reviewed.first().locator('[data-guide="upload-review-cleaned"]')).toContainText(
      "SeriesDescription: PHANTOM X",
    );
    const unconfirmed = page.locator(
      '[data-guide="upload-review-series"][data-state="unconfirmed"]',
    );
    while ((await unconfirmed.count()) > 0) {
      await unconfirmed.first().locator('[data-guide="upload-review-confirm"]').click();
    }
    await page.locator('[data-guide="upload-start"]').click();
    await expect(status).toHaveText("Upload complete.", { timeout: 90_000 });
  });

  await page.goto("/");
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  const seriesId = await openSeries(page, project);
  const tumour = page.locator('[data-guide="task-tumour"]');
  const organ = page.locator('[data-guide="task-organ"]');

  await test.step("the threshold brush paints exactly the marker on the slice", async () => {
    await axialThroughCentre(page, seriesId);
    await tumour.locator('[data-guide="labelmap-label-core"]').click();
    await tumour.locator('[data-guide="labelmap-mode-threshold"]').click();
    await tumour.getByRole("textbox", { name: "Brush diameter" }).fill("40");
    await tumour.getByRole("textbox", { name: "From value" }).fill("350");
    await tumour.getByRole("textbox", { name: "To value" }).fill("450");
    await tumour.getByRole("textbox", { name: "To value" }).press("Tab");
    await expectNoViolations(page);
    const [x, y] = await volumeHook(page, seriesId).clientPoint("axial", RIGHT);
    await page.mouse.move(x, y);
    await expect(page.locator('[data-guide="labelmap-brush"]').first()).toBeVisible();
    await page.mouse.down();
    await page.mouse.up();
    await expect
      .poll(async () => (await maskAt(page, seriesId, RIGHT))[0], {
        message: "the core colour over the marker",
      })
      .toBeGreaterThan(200);
    expect((await maskAt(page, seriesId, RIGHT))[3]).toBeGreaterThan(100);
    expect((await maskAt(page, seriesId, BESIDE))[3], "the body beside it stays clear").toBe(0);

    // Undo and redo the stroke (the shell's keys).
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBe(0);
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBeGreaterThan(100);
    await expect(tumour.locator('[data-guide="labelmap-save-state"]')).toHaveText("Mask saved.", {
      timeout: 20_000,
    });
    await expect(page.locator('[data-guide="save-state"]')).toHaveText("All changes saved.");
  });

  await test.step("the saved mask's voxels are the marker's voxels of the DICOM series", async () => {
    const [mine] = (await project.annotations(seriesId)).filter(
      ({ row }) => row.task === "tumour@1",
    );
    if (!mine) throw new Error("no tumour annotation");
    expect(mine.row.status).toBe("draft");
    const body = mine.payload.body as { mask: { asset: string }; segments: unknown };
    expect(mine.row.assets).toEqual([body.mask.asset]);
    expect(body.segments).toEqual([{ value: 1, label: "core" }]);
    const { geometry, voxels } = await maskVoxels(await project.readAsset(body.mask.asset));
    expect(geometry.dimensions).toEqual([64, 64, 32]);
    // The marker is a 16 mm cube: 4 × 4 pixels of 4 mm on the slice through its centre.
    expect(voxels.length).toBe(16);
    for (const { value, world } of voxels) {
      expect(value).toBe(1);
      expect(world[2]).toBeCloseTo(0, 3);
      expect(orientationPhantomValue(world)).toBe(ORIENTATION_PHANTOM.right);
    }
  });

  await test.step("after a reload the mask shows where it was painted", async () => {
    await page.reload();
    await unlockAgain(page, project);
    await axialThroughCentre(page, seriesId);
    await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[0]).toBeGreaterThan(200);
    expect((await maskAt(page, seriesId, BESIDE))[3]).toBe(0);
    await expect(tumour.locator('[data-guide="labelmap-save-state"]')).toHaveText("Mask saved.");
  });

  let proposal = "";
  await test.step("a processor proposal is shown and taken as the reader's start", async () => {
    // The proposal marks the anterior marker on the same slice, on the series' geometry.
    const [mine] = (await project.annotations(seriesId)).filter(
      ({ row }) => row.task === "tumour@1",
    );
    if (!mine) throw new Error("no tumour annotation");
    const asset = (mine.payload.body as { mask: { asset: string } }).mask.asset;
    const { geometry } = await maskVoxels(await project.readAsset(asset));
    const [I, J, K] = geometry.dimensions;
    const voxels = new Uint8Array(I * J * K);
    for (let j = 0; j < J; j++) {
      for (let i = 0; i < I; i++) {
        const world = indexToWorld(geometry, [i, j, 16]) as Point3;
        if (orientationPhantomValue(world) === ORIENTATION_PHANTOM.anterior) {
          voxels[i + I * (j + J * 16)] = 5;
        }
      }
    }
    const written = await project.propose(
      testInfo.outputPath("proposal.json"),
      "organ@1",
      LABELMAP,
      seriesId,
      await writeLabelmap({ geometry, voxels }),
      (assetId) => ({
        body: {
          mask: { asset: assetId, encoding: "nifti+gzip" },
          segments: [{ value: 5, label: "lung" }],
        },
        selector: { space: "voxel", frameOfReference: "series" },
      }),
    );
    proposal = written.annotationId;

    await page.reload();
    await unlockAgain(page, project);
    await axialThroughCentre(page, seriesId);
    const item = organ.locator('[data-guide="labelmap-proposal"]');
    await expect(item).toContainText("Processor threshold 1.0.0");
    expect((await maskAt(page, seriesId, ANTERIOR))[3]).toBe(0);
    await item.locator('[data-guide="labelmap-proposal-show"]').click();
    await expect.poll(async () => (await maskAt(page, seriesId, ANTERIOR))[1]).toBeGreaterThan(150);
    await expectNoViolations(page);

    await item.locator('[data-guide="labelmap-proposal-edit"]').click();
    await expect(organ.locator('[data-guide="labelmap-save-state"]')).toHaveText("Mask saved.", {
      timeout: 20_000,
    });
    // The reader's own copy: the lung label, made from the proposal.
    const [copy] = (await project.annotations(seriesId)).filter(
      ({ row }) => row.task === "organ@1" && row.provenance.actor.kind === "user",
    );
    if (!copy) throw new Error("no copy of the proposal");
    expect(copy.row.provenance.derivedFrom).toEqual([proposal]);
    const body = copy.payload.body as { mask: { asset: string }; segments: unknown };
    expect(body.segments).toEqual([{ value: 1, label: "lung" }]);
    const { voxels: copied } = await maskVoxels(await project.readAsset(body.mask.asset));
    expect(copied.length).toBeGreaterThan(0);
    for (const { value, world } of copied) {
      expect(value).toBe(1);
      expect(orientationPhantomValue(world)).toBe(ORIENTATION_PHANTOM.anterior);
    }
  });

  await test.step("submit, then reject and accept the proposal in review mode", async () => {
    const section = page.locator('[data-guide="task-section-series"]');
    await section.locator('[data-guide="submit-tasks"]').click();
    await expect(tumour.locator('[data-guide="annotation-status"]')).toHaveText("Submitted");
    await expect(organ.locator('[data-guide="annotation-status"]').first()).toHaveText("Submitted");

    await page.locator('[data-guide="task-mode"]').getByRole("radio", { name: "Review" }).click();
    const review = page
      .locator('[data-guide="review-item"]')
      .filter({ hasText: "Processor threshold 1.0.0" });
    await expect(review.locator('[data-guide="annotation-status"]')).toHaveText("Proposal");
    await expect(review.locator('[data-guide="review-show-mask"]')).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await review.locator('[data-guide="review-reject"]').click();
    await page.locator('[data-guide="verdict-confirm"]').click();
    await expect(review.locator('[data-guide="annotation-status"]')).toHaveText("Rejected");
    await review.locator('[data-guide="review-accept"]').click();
    await page.locator('[data-guide="verdict-confirm"]').click();
    await expect(review.locator('[data-guide="annotation-status"]')).toHaveText("Accepted");
    await expectNoViolations(page);
    const statuses = Object.fromEntries(
      (await project.annotations(seriesId)).map(({ row }) => [row.id, row.status]),
    );
    expect(statuses[proposal]).toBe("accepted");
  });

  await test.step("a proposal whose mask is a gzip bomb fails in its worker; the workspace stays usable", async () => {
    const [mine] = (await project.annotations(seriesId)).filter(
      ({ row }) => row.task === "tumour@1" && row.provenance.actor.kind === "user",
    );
    if (!mine) throw new Error("no tumour annotation");
    const asset = (mine.payload.body as { mask: { asset: string } }).mask.asset;
    const { geometry } = await maskVoxels(await project.readAsset(asset));
    const bomb = await bombMask(geometry);
    expect(bomb.length).toBeLessThan(2 * 1024 * 1024);
    await project.propose(
      testInfo.outputPath("bomb.json"),
      "tumour@1",
      LABELMAP,
      seriesId,
      bomb,
      (assetId) => ({
        body: {
          mask: { asset: assetId, encoding: "nifti+gzip" },
          segments: [{ value: 1, label: "core" }],
        },
        selector: { space: "voxel", frameOfReference: "series" },
      }),
    );
    await page.reload();
    await unlockAgain(page, project);
    await axialThroughCentre(page, seriesId);
    const item = tumour.locator('[data-guide="labelmap-proposal"]');
    await item.locator('[data-guide="labelmap-proposal-show"]').click();
    await expect(item.locator('[data-guide="labelmap-proposal-unreadable"]')).toHaveText(
      "The saved mask cannot be read (format).",
      { timeout: 30_000 },
    );
    // The page survived: the viewer still draws the reader's own mask, and still paints.
    await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBeGreaterThan(0);
    await expect(page.locator('[data-guide="volume-viewer"]')).toHaveAttribute(
      "data-loaded",
      "true",
    );
  });

  expect(await leaks(page)).toEqual([]);
  expect(errors).toEqual([]);
});
