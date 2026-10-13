/**
 * Pixel privacy tools (WP-93), on synthetic files: two ultrasound stills of one series whose top
 * band holds burned-in text (`scripts/seed/synthetic.ts` `burnedInDicom`, "ROSSI MARIA …" in a
 * 5 × 7 font), and a HEIC photo (`packages/deid/tests/heic/photo.heic`, EXIF and XMP naming
 * "Rossi Maria").
 *
 * - the review previews the DICOM series; OCR (Tesseract in a worker) highlights the text in the
 *   band; "Mask the text found" masks it, and a mask added and resized covers the whole band;
 * - the HEIC photo is previewed (libheif) but says why its pixels take no masks;
 * - after the upload, both stored instances have the band black and the rest untouched, the
 *   series' metadata records the masks, the HEIC photo is stored as HEIC without its metadata,
 *   and the viewer decodes it; no plaintext became a Blob or URL, and the CSP held.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { readPart10 } from "@yggdrasil/deid";
import {
  BURNED_IN,
  burnedInDicom,
  burnedInValue,
  newUid,
} from "../../../scripts/seed/synthetic.ts";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockHere, unlockWithDeviceKey } from "./helpers.ts";
import {
  enableViewerHooks,
  instrumentPlaintext,
  LOCAL_SERVICES_ARGS,
  leaks,
  strictCsp,
  viewerHook,
} from "./viewer.ts";

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "thyroid",
      plugin: "ygg.ultrasound@1",
      name: "Thyroid ultrasound",
      formats: ["dicom"],
      deid: { profile: "ps3.15-basic" },
    },
    {
      id: "photo",
      plugin: "ygg.image2d@1",
      name: "Photo",
      formats: ["png", "jpeg", "heic"],
      deid: { profile: "strip-metadata" },
    },
  ],
  structure: { timepoints: [{ id: "visit", name: "Visit" }] },
  tasks: [
    {
      id: "nodule",
      name: "Nodule",
      type: "ygg.geometry.polygon@1",
      level: "asset",
      modality: "thyroid",
      config: { labels: [{ id: "nodule", name: "Nodule", color: "#E5484D" }] },
    },
    {
      id: "lesion",
      name: "Lesion",
      type: "ygg.geometry.polygon@1",
      level: "asset",
      modality: "photo",
      config: { labels: [{ id: "lesion", name: "Lesion", color: "#E5484D" }] },
    },
  ],
});

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });
test.describe.configure({ mode: "serial" });

/** Where the dev Garage serves the presigned URLs (deploy/dev.env). */
const STORAGE_ORIGIN = "http://127.0.0.1:3900";
const HEIC = readFileSync(new URL("../../../packages/deid/tests/heic/photo.heic", import.meta.url));

let project: FreshProject;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  ({ project } = await FreshProject.createActive("privacy", MANIFEST, ["Modena"]));
});

/** The review card of the series whose title starts with `label`. */
const card = (page: Page, label: string) =>
  page.locator('[data-guide="upload-review-series"]').filter({ hasText: label });

test("burned-in text is found, masked before upload, and HEIC photos are taken as they are", async ({
  page,
}, testInfo) => {
  test.setTimeout(360_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(instrumentPlaintext);
  await page.addInitScript(enableViewerHooks);
  await strictCsp(page, STORAGE_ORIGIN);
  const root = testInfo.outputPath("privacy");
  mkdirSync(`${root}/TH-001`, { recursive: true });
  const ids = { patientId: "TH-001", studyUid: newUid(), seriesUid: newUid() };
  writeFileSync(`${root}/TH-001/a.dcm`, burnedInDicom("Rossi^Maria", { ...ids, instance: 1 }));
  writeFileSync(`${root}/TH-001/b.dcm`, burnedInDicom("Rossi^Maria", { ...ids, instance: 2 }));
  writeFileSync(`${root}/TH-001/IMG_0001.HEIC`, HEIC);
  const band = { x: 0, y: 0, width: BURNED_IN.width, height: BURNED_IN.band };

  await test.step("the review finds the text and masks it in the whole series", async () => {
    await signInWithOtp(page, project.admin.email);
    await unlockWithDeviceKey(page, project.admin.device);
    await page.getByRole("link", { name: project.title }).click();
    await page.locator('[data-guide="project-upload"]').click();
    const chooser = page.waitForEvent("filechooser");
    await page.locator('[data-guide="upload-choose-folder"]').click();
    await (await chooser).setFiles(root);
    await expect(page.locator('[data-guide="upload-scan"]')).toContainText("3 files: 2 series");
    await page.getByRole("textbox", { name: "Pseudonym" }).fill("TH-001");
    await page.locator('[data-guide="upload-review"]').click();
    const status = page.locator('[data-guide="upload-status"]');
    await expect(status).toHaveAttribute("data-phase", "review");

    const thyroid = card(page, "Thyroid");
    await expect(thyroid).toHaveAttribute("data-state", "unconfirmed", { timeout: 60_000 });
    const tools = thyroid.locator('[data-guide="upload-review-pixels"]');
    await tools.locator("summary").click();
    await expect(tools.locator('[data-guide="pixels-picture"]')).toBeVisible({ timeout: 30_000 });
    await expect(tools.locator('[data-guide="pixels-image"]')).toContainText(
      `Image 1 of 2 · ${BURNED_IN.width} × ${BURNED_IN.height} pixels`,
    );
    await tools.locator('[data-guide="pixels-find"]').click();
    const ocr = tools.locator('[data-guide="pixels-ocr"]');
    await expect(ocr).toHaveAttribute("data-state", "done", { timeout: 90_000 });
    await expect(ocr).toContainText("MARIA");
    // Every highlight lies in the band of text.
    const boxes = tools.locator('[data-guide="pixels-text-box"]');
    expect(await boxes.count()).toBeGreaterThan(0);
    for (const box of await boxes.all()) {
      const y = Number(await box.getAttribute("y"));
      const height = Number(await box.getAttribute("height"));
      expect(y + height).toBeLessThanOrEqual(BURNED_IN.band);
    }
    await expectNoViolations(page);

    await tools.locator('[data-guide="pixels-mask-text"]').click();
    const masks = tools.locator('[data-guide="pixels-mask"]');
    await expect(masks).toHaveCount(1);
    await expect(tools.locator('[data-guide="pixels-mask-rect"]')).toHaveCount(1);
    // A mask over the whole band, by hand: added, then resized.
    await tools.locator('[data-guide="pixels-add"]').click();
    await expect(masks).toHaveCount(2);
    const height = masks.nth(1).getByRole("textbox", { name: "Height" });
    await height.fill(String(BURNED_IN.band));
    await height.press("Enter");
    await expect(tools).toHaveAttribute("data-masks", "2");
    await expect(tools.locator('[data-guide="pixels-mask-rect"]').nth(1)).toHaveAttribute(
      "height",
      String(BURNED_IN.band),
    );

    // The HEIC photo is previewed, but its pixels would be encoded again to mask them.
    const photo = card(page, "IMG_0001.HEIC");
    await expect(photo).toContainText("Photos can show faces");
    const photoTools = photo.locator('[data-guide="upload-review-pixels"]');
    await photoTools.locator("summary").click();
    await expect(photoTools.locator('[data-guide="pixels-picture"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(photoTools.locator('[data-guide="pixels-mask-problem"]')).toHaveAttribute(
      "data-problem",
      "compressed",
    );
    await expect(photoTools.locator('[data-guide="pixels-add"]')).toHaveCount(0);
    await expect(photo.locator('[data-guide="upload-review-summary"]')).toContainText("Exif");
    await expectNoViolations(page);

    for (const reviewed of [thyroid, photo]) {
      await reviewed.locator('[data-guide="upload-review-confirm"]').click();
    }
    await page.locator('[data-guide="upload-start"]').click();
    await expect(status).toHaveText("Upload complete.", { timeout: 120_000 });
  });

  let photoSeries = "";
  await test.step("the stored pixels are masked, and the photo is HEIC without metadata", async () => {
    const all = await project.seriesList();
    expect(all.map(({ modality }) => modality).sort()).toEqual(["photo", "thyroid"]);
    const thyroid = all.find(({ modality }) => modality === "thyroid")?.id ?? "";
    photoSeries = all.find(({ modality }) => modality === "photo")?.id ?? "";

    const meta = await project.seriesMeta(thyroid);
    const recorded = meta.pixelMasks as { x: number; y: number; width: number; height: number }[];
    expect(recorded).toHaveLength(2);
    expect(recorded[1]).toEqual(band);

    const assets = await project.assetsOf(thyroid);
    expect(assets).toHaveLength(2);
    for (const asset of assets) {
      expect(Buffer.from(asset.bytes).toString("latin1")).not.toContain("Rossi");
      const pixels = new Uint8Array(
        readPart10(asset.bytes).dict["7FE00010"]?.Value?.[0] as ArrayBuffer,
      );
      const { width, height } = BURNED_IN;
      expect(pixels).toHaveLength(width * height);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const expected = y < BURNED_IN.band ? 0 : burnedInValue(x, y);
          if (pixels[y * width + x] !== expected) {
            throw new Error(`pixel (${x}, ${y}) is ${pixels[y * width + x]}, not ${expected}`);
          }
        }
      }
    }

    const [stored] = await project.assetsOf(photoSeries);
    expect(stored?.meta).toEqual({
      kind: "asset",
      format: "heic",
      mediaType: "image/heic",
      image: { width: 64, height: 48 },
    });
    const text = Buffer.from(stored?.bytes ?? new Uint8Array()).toString("latin1");
    expect(text).not.toContain("Rossi");
    expect(text).not.toContain("SyntheticCam");
    expect(stored?.bytes.length).toBe(HEIC.length);
  });

  await test.step("the viewer decodes the HEIC photo", async () => {
    await page.goto(`/projects/${project.id}/workspace?item=${photoSeries}`);
    await unlockHere(page);
    await expect(page.locator('[data-guide="stack-viewer"]')).toHaveAttribute(
      "data-state",
      "ready",
      { timeout: 30_000 },
    );
    // The source's pixel (20, 10) was (80, 50, 128); HEVC keeps it near.
    const [r = 0, g = 0, b = 0] = await viewerHook(page, photoSeries).imageValues([20, 10]);
    expect(Math.abs(r - 80)).toBeLessThan(12);
    expect(Math.abs(g - 50)).toBeLessThan(12);
    expect(Math.abs(b - 128)).toBeLessThan(12);
    expect(await leaks(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
});
