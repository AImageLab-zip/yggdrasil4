/**
 * 2D labelmaps (WP-57): masks of an asset-level labelmap task lie on the pixel grid of one image
 * (`specs/geometry/volume-v1.md` §6, 2D targets) and show over it in the stack viewer, under the
 * strict Content Security Policy:
 *
 * - a processor proposal on a PNG (written and signed as the registered processor does) shows on
 *   request at exactly the pixels it marks, in its labels' colours, with its segments listed;
 *   the opacity setting changes how it is drawn, and hiding it clears it;
 * - the reader's own saved 2D mask shows at once, and "Show my mask" hides it;
 * - a proposal whose mask is on another grid is refused (`geometry`), and nothing else breaks.
 */
import { expect, type Page, test } from "@playwright/test";
import { pixelGeometry, writeLabelmap } from "../../../packages/cornerstone/src/labelmapFile.ts";
import { ORIENTATION_PNG, orientationPng } from "../../../scripts/seed/synthetic.ts";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockWithRecoveryCode } from "./helpers.ts";
import {
  enableViewerHooks,
  instrumentPlaintext,
  LOCAL_SERVICES_ARGS,
  leaks,
  strictCsp,
  viewerHook,
} from "./viewer.ts";

const LABELMAP = "ygg.segmentation.labelmap@1";
const LESION = "#E5484D";
const SCAR = "#30A46C";

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "photo",
      plugin: "ygg.image2d@1",
      name: "Photo",
      formats: ["png"],
      deid: { profile: "strip-metadata" },
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [
    {
      id: "lesion",
      name: "Lesion mask",
      type: LABELMAP,
      level: "asset",
      modality: "photo",
      config: {
        labels: [
          { id: "lesion", name: "Lesion", color: LESION },
          { id: "scar", name: "Scar", color: SCAR },
        ],
      },
    },
    {
      id: "outline",
      name: "Outline",
      type: LABELMAP,
      level: "asset",
      modality: "photo",
      config: { labels: [{ id: "lesion", name: "Lesion", color: LESION }] },
    },
  ],
  processors: [
    {
      id: "segmenter",
      trigger: "manual",
      access: "per-job",
      outputs: [
        { output: "lesion", task: "lesion" },
        { output: "outline", task: "outline" },
      ],
    },
  ],
});

const DESCRIPTOR = {
  id: "ygg.segmenter",
  version: "1.0.0",
  name: "Segmenter",
  inputs: { level: "series", modalities: ["ygg.image2d@1"] },
  outputs: [
    { id: "lesion", type: LABELMAP, labels: ["lesion", "scar"] },
    { id: "outline", type: LABELMAP, labels: ["lesion"] },
  ],
  triggers: ["manual"],
  access: "per-job",
};

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });

/** Where the dev Garage serves the presigned URLs (deploy/dev.env). */
const STORAGE_ORIGIN = "http://127.0.0.1:3900";

const { width, height }: { width: number; height: number } = ORIENTATION_PNG;

const viewerState = (page: Page) =>
  expect(page.locator('[data-guide="stack-viewer"]')).toHaveAttribute("data-state", "ready", {
    timeout: 30_000,
  });
/** Pixels of the picture: its red marker (top left), its blue one (top right), the middle. */
const RED: [number, number] = [4, 3];
const BLUE: [number, number] = [width - 5, 3];
const MIDDLE: [number, number] = [width / 2, height / 2];
const BOTTOM: [number, number] = [4, height - 3];

/** A mask on the picture's pixel grid: `value` wherever `inside(x, y)`. */
function mask(
  marks: readonly [(x: number, y: number) => boolean, number][],
  w = width,
  h = height,
) {
  const voxels = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (const [inside, value] of marks) if (inside(x, y)) voxels[x + w * y] = value;
    }
  }
  return writeLabelmap({ geometry: pixelGeometry(w, h), voxels });
}

const hex = (color: string) =>
  [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16)) as [number, number, number];

/** Expects the mask layer at `pixel` to be `color` (or clear, for null) at about `alpha`. */
async function expectMask(
  page: Page,
  seriesId: string,
  pixel: [number, number],
  color: string | null,
  alpha?: number,
) {
  const hook = viewerHook(page, seriesId);
  if (color === null) {
    await expect
      .poll(async () => (await hook.labelmapImage(pixel))[3], { message: "clear" })
      .toBe(0);
    return;
  }
  await expect
    .poll(async () => (await hook.labelmapImage(pixel))[3], { message: `${color} drawn` })
    .toBeGreaterThan(0);
  const [r, g, b, a] = await hook.labelmapImage(pixel);
  // The canvas stores premultiplied colour: the channels come back within a step or two.
  const [er, eg, eb] = hex(color);
  for (const [actual, expected] of [
    [r, er],
    [g, eg],
    [b, eb],
  ] as const) {
    expect(Math.abs(actual - expected), `${color} at ${pixel}`).toBeLessThanOrEqual(3);
  }
  if (alpha !== undefined) expect(Math.abs(a - alpha), `alpha at ${pixel}`).toBeLessThanOrEqual(1);
}

test("2D labelmaps: a processor's mask and the reader's on a PNG, segments, opacity and visibility", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    // The reload asks for the session before the keys are unlocked again.
    const signedOut = message.text().includes("status of 401 (Unauthorized)");
    if (message.type() === "error" && !signedOut) errors.push(message.text());
  });
  await page.addInitScript(instrumentPlaintext);
  await page.addInitScript(enableViewerHooks);
  await strictCsp(page, STORAGE_ORIGIN);

  const { project, sites } = await FreshProject.createActive("labelmap2d", MANIFEST, ["Modena"]);
  await project.registerProcessor("segmenter", DESCRIPTOR);
  const site = sites.get("Modena") ?? "";
  const { series } = await project.createSeries(site, "IMG-001", "photo", "ygg.image2d@1");
  const image = await project.uploadAsset(series, orientationPng(), {
    kind: "asset",
    format: "png",
    mediaType: "image/png",
    image: { width, height },
  });
  const target = { kind: "asset" as const, id: image };
  const pixelPayload = (asset: string, segments: { value: number; label: string }[]) => ({
    body: { mask: { asset, encoding: "nifti+gzip" }, segments },
    selector: { space: "pixel" },
  });
  // The processor's proposal: lesion (value 4) over the red marker, scar (9) over the blue one.
  const proposal = await project.propose(
    test.info().outputPath("proposal.json"),
    "lesion@1",
    LABELMAP,
    series,
    await mask([
      [(x, y) => x < 12 && y < 8, 4],
      [(x, y) => x >= width - 12 && y < 8, 9],
    ]),
    (asset) =>
      pixelPayload(asset, [
        { value: 4, label: "lesion" },
        { value: 9, label: "scar" },
      ]),
    target,
  );
  // Another task's, on a turned grid (height × width): readers refuse it.
  const turned = await project.propose(
    test.info().outputPath("turned.json"),
    "outline@1",
    LABELMAP,
    series,
    await mask([[(x, y) => x < 4 && y < 4, 1]], height, width),
    (asset) => pixelPayload(asset, [{ value: 1, label: "lesion" }]),
    target,
  );

  await signInWithOtp(page, project.admin.email);
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  await page.getByRole("link", { name: project.title }).click();
  await page.locator('[data-guide="project-workspace"]').click();
  await expect(page.locator('[data-guide="worklist-tree"]')).toBeVisible();
  for (const kind of ["patient", "study"]) {
    const collapsed = page.locator(`[data-guide="worklist-${kind}"][aria-expanded="false"]`);
    while ((await collapsed.count()) > 0) await collapsed.first().getByRole("button").click();
  }
  await page.locator('[data-guide="worklist-series"]').first().click();
  await viewerState(page);
  expect(new URL(page.url()).searchParams.get("item")).toBe(series);
  const field = page.locator('[data-guide="task-lesion"]');
  const proposals = field.locator('[data-guide="labelmap-proposal"]');

  await test.step("the task says its masks are shown read-only, and lists the proposals", async () => {
    await expect(field.locator('[data-guide="labelmap-unavailable"]')).toHaveText(
      "Masks on single images are shown read-only: painting them is not available yet.",
    );
    await expect(proposals).toHaveCount(1);
    await expectMask(page, series, RED, null);
  });

  const first = field.locator(`[data-proposal="${proposal.annotationId}"]`);
  await test.step("a processor's 2D mask shows on its pixels with its segments", async () => {
    await expect(first).toHaveCount(1);
    await first.locator('[data-guide="labelmap-proposal-show"]').click();
    const segments = first.locator('[data-guide="labelmap-proposal-segments"] li');
    await expect(segments).toHaveText(["Lesion", "Scar"]);
    // Others' masks: 0.55 × 0.8 of full opacity.
    await expectMask(page, series, RED, LESION, 112);
    await expectMask(page, series, BLUE, SCAR, 112);
    await expectMask(page, series, MIDDLE, null);
    await expectMask(page, series, BOTTOM, null);
    await expectNoViolations(page);
  });

  await test.step("the opacity setting redraws the mask; hiding it clears it", async () => {
    const opacity = field.getByRole("textbox", { name: "Mask opacity" });
    await opacity.fill("100");
    await opacity.press("Tab");
    await expectMask(page, series, RED, LESION, 204);
    await opacity.fill("0");
    await opacity.press("Tab");
    await expectMask(page, series, RED, null);
    await opacity.fill("50");
    await opacity.press("Tab");
    await expectMask(page, series, RED, LESION, 102);
    await first.locator('[data-guide="labelmap-proposal-show"]').click();
    await expectMask(page, series, RED, null);
    await expectMask(page, series, BLUE, null);
  });

  await test.step("a mask on another pixel grid is refused", async () => {
    const other = page
      .locator('[data-guide="task-outline"]')
      .locator(`[data-proposal="${turned.annotationId}"]`);
    await other.locator('[data-guide="labelmap-proposal-show"]').click();
    await expect(other.locator('[data-guide="labelmap-proposal-unreadable"]')).toHaveText(
      "The saved mask cannot be read (geometry).",
    );
    await expectMask(page, series, RED, null);
    await other.locator('[data-guide="labelmap-proposal-show"]').click();
  });

  await test.step("the reader's own 2D mask shows at once; Show my mask hides it", async () => {
    // A mask the reader saved (from another device): scar along the bottom rows.
    const own = await project.uploadAsset(
      series,
      await mask([[(_x, y) => y >= height - 4, 2]]),
      { kind: "asset", format: "nifti", mediaType: "application/gzip" },
      "derived",
    );
    await project.annotate(
      "lesion@1",
      LABELMAP,
      target,
      pixelPayload(own, [{ value: 2, label: "scar" }]),
      [own],
    );
    await page.reload();
    await page.getByRole("textbox", { name: "Recovery code" }).fill(project.admin.recoveryCode);
    await page.getByRole("button", { name: "Unlock with recovery code" }).click();
    await page.getByRole("button", { name: "Not now" }).click();
    await viewerState(page);
    await expect(field.locator('[data-guide="labelmap-mask-segments"] li')).toHaveText(["Scar"]);
    // The reader's own masks are drawn at the opacity itself (50 % now, kept on this device).
    await expectMask(page, series, BOTTOM, SCAR, 128);
    await expectMask(page, series, RED, null);
    const visible = field.locator('[data-guide="labelmap-visible"]');
    await expect(visible).toHaveAttribute("aria-pressed", "true");
    await visible.click();
    await expectMask(page, series, BOTTOM, null);
    await visible.click();
    await expectMask(page, series, BOTTOM, SCAR, 128);
    await expectNoViolations(page);
  });

  await test.step("no Blob, File, object URL, CSP violation or error", async () => {
    expect(await leaks(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
});
