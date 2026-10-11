/**
 * The landing page's pictures (WP-109, spec §16): the workspace on synthetic anatomy
 * (`scripts/seed/anatomy.ts`), captured from the E2E stack, never from real patient data.
 *
 * A fresh project gets a contrast CT, a four-sequence brain MRI and a skin photo, uploaded
 * through the real ingest (the CT's review screen is one picture) or the API (the photo); a
 * registered processor proposes a liver segmentation. The spec then writes WebP files to
 * `apps/landing/src/assets/screenshots/` (ImageMagick's `magick` converts them). It only runs when
 * asked:
 *
 *   YGG_LANDING_SCREENSHOT=1 pnpm --filter @yggdrasil/web exec playwright test landing-screenshots
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { indexToWorld } from "../../../packages/cornerstone/src/geometry.ts";
import { writeLabelmap } from "../../../packages/cornerstone/src/labelmapFile.ts";
import {
  brainMr,
  CHEST_CT,
  chestCt,
  chestCtVolume,
  chestSegment,
  LESION_PHOTO,
  lesionOutline,
  lesionPhoto,
} from "../../../scripts/seed/anatomy.ts";
import { newUid, synthPng } from "../../../scripts/seed/synthetic.ts";
import { FreshProject } from "./fresh.ts";
import { operatorSql, signInWithOtp, unlockWithDeviceKey } from "./helpers.ts";
import { volumeLoaded } from "./phantom.ts";
import { enableViewerHooks, volumeHook } from "./viewer.ts";

const OUTPUT = new URL("../../landing/src/assets/screenshots/", import.meta.url).pathname;
const TITLE = "Showcase: synthetic anatomy";
const LABELMAP = "ygg.segmentation.labelmap@1";
const POLYGON = "ygg.geometry.polygon@1";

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
    {
      id: "brain",
      plugin: "ygg.volume@1",
      name: "Brain MRI",
      sequences: [
        { id: "t1", name: "T1" },
        { id: "t1c", name: "T1c" },
        { id: "t2", name: "T2" },
        { id: "flair", name: "FLAIR" },
      ],
      formats: ["dicom"],
      deid: { profile: "ps3.15-basic", options: ["clean-descriptors"] },
      layout: "mpr",
      hangingProtocol: "t1-t1c-t2-flair",
    },
    {
      id: "photo",
      plugin: "ygg.image2d@1",
      name: "Clinical photo",
      formats: ["png", "jpeg"],
      deid: { profile: "strip-metadata" },
      layout: "single",
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [
    {
      id: "finding",
      name: "Finding",
      type: "ygg.classification.single@1",
      level: "series",
      modality: "ct",
      config: {
        options: [
          { id: "normal", name: "Normal" },
          { id: "focal", name: "Focal liver lesion" },
        ],
      },
    },
    {
      id: "liver",
      name: "Liver segmentation",
      type: LABELMAP,
      level: "series",
      modality: "ct",
      config: {
        labels: [
          { id: "liver", name: "Liver", color: "#30A46C" },
          { id: "lesion", name: "Lesion", color: "#E5484D" },
        ],
      },
    },
    {
      id: "tumour",
      name: "Tumour",
      type: LABELMAP,
      level: "series",
      modality: "brain",
      config: {
        labels: [
          { id: "core", name: "Enhancing core", color: "#E5484D" },
          { id: "edema", name: "Oedema", color: "#0091FF" },
        ],
      },
    },
    {
      id: "outline",
      name: "Lesion outline",
      type: POLYGON,
      level: "asset",
      modality: "photo",
      config: { labels: [{ id: "lesion", name: "Lesion", color: "#FFB224" }] },
    },
  ],
  processors: [
    {
      id: "liver-seg",
      trigger: "manual",
      access: "per-job",
      outputs: [{ output: "liver", task: "liver" }],
    },
  ],
});

const DESCRIPTOR = {
  id: "ygg.liver-seg",
  version: "1.0.0",
  name: "Liver segmentation",
  inputs: { level: "series", modalities: ["ygg.volume@1"] },
  outputs: [{ id: "liver", type: LABELMAP, labels: ["liver", "lesion"] }],
  triggers: ["manual"],
  access: "per-job",
};

test.skip(
  !process.env.YGG_LANDING_SCREENSHOT,
  "set YGG_LANDING_SCREENSHOT=1 to refresh the pictures",
);

test.use({ viewport: { width: 1600, height: 1000 }, colorScheme: "dark" });

/** A region of the page, in CSS pixels. */
type Clip = { x: number; y: number; width: number; height: number };

/**
 * Saves a PNG of `target` (the page, a region of it, or one element) and converts it to WebP at
 * full size and 800 pixels wide, as `<name>.webp` and `<name>-800.webp` (or at `widths` alone).
 */
async function picture(
  target: Page | Locator,
  name: string,
  dir: string,
  options: { clip?: Clip; fullPage?: boolean; widths?: readonly number[] } = {},
): Promise<void> {
  const png = `${dir}/${name}.png`;
  const { clip, fullPage, widths } = options;
  await target.screenshot({ path: png, animations: "disabled", clip, fullPage });
  mkdirSync(OUTPUT, { recursive: true });
  const convert = (width: number | null, file: string) =>
    execFileSync("magick", [
      png,
      // Shrink only: a picture narrower than `width` keeps its size.
      ...(width ? ["-resize", `${width}x>`] : []),
      "-strip",
      "-quality",
      "80",
      "-define",
      "webp:method=6",
      `${OUTPUT}${file}`,
    ]);
  if (widths) {
    for (const width of widths) convert(width, `${name}.webp`);
    return;
  }
  convert(null, `${name}.webp`);
  convert(800, `${name}-800.webp`);
}

/** The page's main column, under the header (which names the test account). */
const COLUMN: Clip = { x: 320, y: 56, width: 960, height: 760 };

/** Writes `files` under the test's output directory and returns their paths. */
function written(dir: string, prefix: string, files: Uint8Array[]): string[] {
  return files.map((bytes, i) => {
    const path = `${dir}/${prefix}-${String(i).padStart(3, "0")}.dcm`;
    writeFileSync(path, bytes);
    return path;
  });
}

/** Uploads `paths` (one patient) through the upload page, naming the patient `pseudonym`. */
async function upload(
  page: Page,
  project: FreshProject,
  paths: string[],
  pseudonym: string,
  beforeStart?: () => Promise<void>,
): Promise<void> {
  await page.goto(`/projects/${project.id}/upload`);
  const chooser = page.waitForEvent("filechooser");
  await page.locator('[data-guide="upload-choose-files"]').click();
  await (await chooser).setFiles(paths);
  await expect(page.locator('[data-guide="upload-scan"]')).toContainText(`${paths.length} file`, {
    timeout: 60_000,
  });
  await page
    .locator('[data-guide="upload-patient"]')
    .getByRole("textbox", { name: "Pseudonym" })
    .fill(pseudonym);
  const status = page.locator('[data-guide="upload-status"]');
  await page.locator('[data-guide="upload-review"]').click();
  await expect(status).toHaveAttribute("data-phase", "review");
  const reviewed = page.locator('[data-guide="upload-review-series"]');
  await expect(reviewed.and(page.locator('[data-state="running"]'))).toHaveCount(0, {
    timeout: 120_000,
  });
  const unconfirmed = page.locator('[data-guide="upload-review-series"][data-state="unconfirmed"]');
  while ((await unconfirmed.count()) > 0) {
    await unconfirmed.first().locator('[data-guide="upload-review-confirm"]').click();
  }
  await beforeStart?.();
  await page.locator('[data-guide="upload-start"]').click();
  await expect(status).toHaveText("Upload complete.", { timeout: 180_000 });
}

/** Opens the workspace with every patient and study expanded. */
async function openWorkspace(page: Page, project: FreshProject): Promise<void> {
  await page.goto(`/projects/${project.id}/workspace`);
  await expect(page.locator('[data-guide="worklist-tree"]')).toBeVisible();
  for (const kind of ["patient", "study"]) {
    const collapsed = page.locator(`[data-guide="worklist-${kind}"][aria-expanded="false"]`);
    while ((await collapsed.count()) > 0) await collapsed.first().getByRole("button").click();
  }
}

/** Dismisses the first-run tour offer: it is for people, not for the pictures. */
async function noTour(page: Page): Promise<void> {
  const dismiss = page.getByRole("button", { name: "No thanks" });
  if (await dismiss.isVisible()) await dismiss.click();
  await page.mouse.move(0, 0);
}

/** Clicks world position `world` in view `plane` of series `id`, moving the crosshairs there. */
async function crosshairsAt(
  page: Page,
  id: string,
  plane: string,
  world: [number, number, number],
): Promise<void> {
  const [x, y] = await volumeHook(page, id).clientPoint(plane, world);
  await page.mouse.move(x - 5, y - 5);
  await page.mouse.click(x, y);
}

/** The quarter of `locator`'s box at column `column` and row `row` (0 or 1). */
async function quarter(locator: Locator, column: 0 | 1, row: 0 | 1): Promise<Clip> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("not on screen");
  const width = Math.floor(box.width / 2);
  const height = Math.floor(box.height / 2);
  return { x: box.x + column * width, y: box.y + row * height, width, height };
}

test("the landing page's pictures", async ({ page }, testInfo) => {
  test.setTimeout(900_000);
  const dir = testInfo.outputPath("pictures");
  mkdirSync(dir, { recursive: true });
  await page.addInitScript(enableViewerHooks);

  const { project, sites } = await FreshProject.createActive("showcase", MANIFEST, ["Modena"]);
  operatorSql("UPDATE projects SET title = %s WHERE id = %s", [TITLE, project.id]);
  await project.registerProcessor("liver-seg", DESCRIPTOR);

  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);

  await test.step("upload the CT; the review screen shows what de-identification removed", async () => {
    const ct = chestCt("Rossi^Maria", {
      patientId: "MRN-0042-7781",
      studyUid: newUid(),
      studyDate: "20260312",
    });
    await upload(page, project, written(dir, "ct", ct.files), "LIV-014", async () => {
      await noTour(page);
      await picture(page, "upload-review", dir, { clip: { ...COLUMN, y: 330, height: 520 } });
    });
  });

  await test.step("upload the brain MRI", async () => {
    const studyUid = newUid();
    const files = (
      [
        ["t1", "AX T1"],
        ["t1c", "AX T1C POST"],
        ["t2", "AX T2"],
        ["flair", "AX T2 FLAIR"],
      ] as const
    ).flatMap(
      ([sequence, description]) =>
        brainMr("Bianchi^Luca", sequence, {
          description,
          studyUid,
          patientId: "MRN-0042-9120",
          studyDate: "20260407",
        }).files,
    );
    await upload(page, project, written(dir, "brain", files), "NEU-007");
  });

  await test.step("the photo and its outline, through the API", async () => {
    const created = await project.createSeries(
      sites.get("Modena") ?? "",
      "DER-031",
      "photo",
      "ygg.image2d@1",
      undefined,
      {
        study: { timepoint: "baseline", label: "baseline" },
        series: { description: "Pigmented lesion, left shoulder" },
      },
    );
    const asset = await project.uploadAsset(created.series, lesionPhoto(), {
      kind: "asset",
      format: "png",
      mediaType: "image/png",
      image: { width: LESION_PHOTO.width, height: LESION_PHOTO.height },
    });
    await project.annotate(
      "outline@1",
      POLYGON,
      { kind: "asset", id: asset },
      {
        body: { label: "lesion" },
        selector: { space: "pixel", geometry: { type: "Polygon", coordinates: [lesionOutline()] } },
      },
    );
  });

  await openWorkspace(page, project);
  await page.locator('[data-guide="worklist-series"]').filter({ hasText: /chest/ }).click();
  await noTour(page);
  await volumeLoaded(page);
  const ctId = new URL(page.url()).searchParams.get("item") ?? "";

  await test.step("a processor proposes the liver and the lesion", async () => {
    const meta = await project.seriesMeta(ctId);
    const geometry = meta.geometry as Parameters<typeof indexToWorld>[0];
    const [I, J, K] = geometry.dimensions;
    const voxels = new Uint8Array(I * J * K);
    for (let k = 0; k < K; k++) {
      for (let j = 0; j < J; j++) {
        for (let i = 0; i < I; i++) {
          const [x, y, z] = indexToWorld(geometry, [i, j, k]);
          voxels[i + I * (j + J * k)] = chestSegment(x, y, z);
        }
      }
    }
    await project.propose(
      testInfo.outputPath("proposal.json"),
      "liver@1",
      LABELMAP,
      ctId,
      await writeLabelmap({ geometry, voxels }),
      (assetId) => ({
        body: {
          mask: { asset: assetId, encoding: "nifti+gzip" },
          segments: [
            { value: 1, label: "liver" },
            { value: 2, label: "lesion" },
          ],
        },
        selector: { space: "voxel", frameOfReference: "series" },
      }),
    );
  });

  const viewer = page.locator('[data-guide="volume-viewer"]');
  await test.step("the CT in MPR, crosshairs on the liver lesion, the proposal shown", async () => {
    await page.reload();
    await unlockWithDeviceKey(page, project.admin.device).catch(() => undefined);
    await volumeLoaded(page);
    // A press near a reference line drags it, so each click lands away from them: first the
    // axial plane down to the lesion from the coronal view, then the other two from the axial.
    const hook = volumeHook(page, ctId);
    await crosshairsAt(page, ctId, "coronal", [-60, (await hook.focalPoint("coronal"))[1], -82]);
    await expect.poll(async () => (await hook.focalPoint("axial"))[2]).toBeCloseTo(-82, -1);
    await crosshairsAt(page, ctId, "axial", [-82, -20, -82]);
    await expect.poll(async () => (await hook.focalPoint("sagittal"))[0]).toBeCloseTo(-82, -1);
    const proposal = page.locator('[data-guide="task-liver"] [data-guide="labelmap-proposal"]');
    await proposal.locator('[data-guide="labelmap-proposal-show"]').click();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(1500);
    await picture(page, "workspace-ct", dir);
    await picture(page, "ct-mpr", dir, { clip: (await viewer.boundingBox()) ?? undefined });
  });

  await test.step("the CT with a volume rendering", async () => {
    await page.getByRole("radio", { name: "mpr-3d" }).click();
    // The volume rendering loads the whole series again, slowly in a software renderer.
    await expect(viewer).toHaveAttribute("data-loaded", "true", { timeout: 300_000 });
    await page.waitForTimeout(6000);
    await page.mouse.move(0, 0);
    await picture(page, "ct-3d", dir, { clip: await quarter(viewer, 1, 1) });
  });

  await test.step("the brain MRI in its four-sequence hanging protocol", async () => {
    await openWorkspace(page, project);
    await page
      .locator('[data-guide="worklist-study"]')
      .filter({ hasText: "baseline" })
      .last()
      .click();
    const protocol = page.locator('[data-guide="hanging-protocol"]');
    await expect(protocol).toHaveAttribute("data-protocol", "t1-t1c-t2-flair", { timeout: 30_000 });
    for (const cell of await protocol.locator('[data-guide="hanging-cell"]').all()) {
      await expect(cell.locator('[data-guide="volume-viewer"]')).toHaveAttribute(
        "data-loaded",
        "true",
        { timeout: 60_000 },
      );
    }
    await noTour(page);
    await page.waitForTimeout(1500);
    await picture(page, "workspace-brain", dir);
    await picture(page, "brain-grid", dir, { clip: (await protocol.boundingBox()) ?? undefined });
  });

  await test.step("the skin photo with its outline", async () => {
    await openWorkspace(page, project);
    await page
      .locator('[data-guide="worklist-series"]')
      .filter({ hasText: /lesion/ })
      .click();
    await noTour(page);
    await page.waitForTimeout(3000);
    await picture(page, "workspace-photo", dir);
    // The photo alone: the viewer letterboxes it at its 4:3 aspect.
    const box = await page.locator('[data-guide="stack-viewer"]').boundingBox();
    if (!box) throw new Error("no photo viewer");
    const height = Math.floor(box.width * 0.75);
    await picture(page, "photo-view", dir, {
      clip: {
        x: box.x,
        y: box.y + Math.floor((box.height - height) / 2),
        width: box.width,
        height,
      },
    });
  });

  await test.step("the export page, with this server's export worker registered", async () => {
    await page.goto(`/projects/${project.id}/export`);
    await page.locator('[data-guide="export-register-bundled-open"]').click();
    const dialog = page.locator('[data-guide="export-register-bundled"]');
    await dialog.locator('[data-guide="export-register-submit"]').click();
    await expect(dialog.getByRole("status")).toContainText("Registered.");
    await dialog.locator('[data-guide="export-register-done"]').click();
    await expect(page.locator('[data-guide="export-tree-patient"]')).toHaveCount(3, {
      timeout: 30_000,
    });
  });

  for (const scheme of ["light", "dark"] as const) {
    await test.step(`the processors and export pages (${scheme})`, async () => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(`/projects/${project.id}/processors`);
      await expect(page.getByText("Succeeded").last()).toBeVisible({ timeout: 30_000 });
      await noTour(page);
      await picture(page, `processors-${scheme}`, dir, { clip: { ...COLUMN, height: 520 } });
      await page.goto(`/projects/${project.id}/export`);
      await expect(page.locator('[data-guide="export-tree-patient"]')).toHaveCount(3, {
        timeout: 30_000,
      });
      await noTour(page);
      await picture(page, `export-${scheme}`, dir, { clip: COLUMN });
    });
  }

  await test.step("a slice of the CT, for the privacy diagram", async () => {
    const { size, slices, thickness } = CHEST_CT;
    const voxels = chestCtVolume();
    const k = Math.round(-82 / thickness + slices / 2);
    const grey = (hu: number) =>
      Math.max(0, Math.min(255, Math.round(((hu - 40) / 400 + 0.5) * 255)));
    const png = synthPng({ width: size, height: size, colourType: 0, bitDepth: 8 }, (x, y) => [
      grey(voxels[(k * size + y) * size + x] ?? -1024),
    ]);
    writeFileSync(`${dir}/ct-slice.png`, png);
    execFileSync("magick", [
      `${dir}/ct-slice.png`,
      "-gravity",
      "center",
      "-crop",
      "220x220+0-6",
      "-resize",
      "208x",
      "-quality",
      "82",
      `${OUTPUT}ct-slice.webp`,
    ]);
  });
});
