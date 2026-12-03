/**
 * Layouts suited to the series (plugin API 1.3.0, `layoutsFor`): a NIfTI volume is one file the
 * stack viewer cannot page through, so its series offers no `stack` layout, and a manifest entry
 * whose default layout is `stack` opens it in the first layout that suits it (MPR).
 */
import { gzipSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { orientationPhantom } from "../../../scripts/seed/synthetic.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockHere, unlockWithDeviceKey } from "./helpers.ts";
import { LOCAL_SERVICES_ARGS } from "./viewer.ts";

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "mr",
      plugin: "ygg.volume@1",
      name: "MR",
      formats: ["dicom", "nifti"],
      deid: { profile: "ps3.15-basic" },
      layout: "stack",
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [],
});

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });

test("a NIfTI series offers no stack layout and opens in MPR", async ({ page }) => {
  test.setTimeout(120_000);
  const { project, sites } = await FreshProject.createActive("layouts", MANIFEST, ["Modena"]);
  const { series } = await project.createSeries(
    sites.get("Modena") ?? "",
    "LAY-001",
    "mr",
    "ygg.volume@1",
  );
  await project.uploadAsset(series, gzipSync(orientationPhantom("sform-las")), {
    kind: "asset",
    format: "nifti",
    mediaType: "application/gzip",
  });
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(`/projects/${project.id}/workspace?item=${series}`);
  await unlockHere(page);

  const viewer = page.locator('[data-guide="volume-viewer"]');
  await expect(viewer).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await expect(viewer).toHaveAttribute("data-layout", "mpr");
  const layouts = page.locator('[data-guide="viewer-layouts"]');
  // Icons, each named.
  await expect
    .poll(() =>
      layouts
        .getByRole("radio")
        .evaluateAll((radios) => radios.map((radio) => radio.getAttribute("aria-label"))),
    )
    .toEqual(["Three planes", "One plane", "Three planes and 3D", "3D"]);
  await expect(page.locator('[data-guide="stack-viewer"]')).toHaveCount(0);
  await expect(page.getByText(/Unsupported format/)).toHaveCount(0);

  // A button shows the hand. Switching layout leaves the layouts' buttons where they are (the
  // one plane's Axial, Sagittal and Coronal come after them): the pointer stays on the button.
  const layoutsAt = () =>
    layouts
      .getByRole("radio")
      .evaluateAll((radios) => radios.map((radio) => radio.getBoundingClientRect().left));
  const button = page.locator('[data-guide="viewer-layout-plane"]');
  expect(await button.evaluate((element) => getComputedStyle(element).cursor)).toBe("pointer");
  const before = await layoutsAt();
  for (const [key, layout] of [
    ["Shift+S", "plane"],
    ["Shift+T", "mpr-3d"],
    ["Shift+M", "mpr"],
  ] as const) {
    await page.keyboard.press(key);
    await expect(viewer).toHaveAttribute("data-layout", layout);
    expect(await layoutsAt(), layout).toEqual(before);
  }
});
