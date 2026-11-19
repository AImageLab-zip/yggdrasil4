/**
 * An item's history (spec §12): the annotation sessions that changed it, in view mode. A member
 * previews a session (its answers as text in the panel), deletes one of their sessions (its work
 * reverted, the session kept and marked deleted) and restores an earlier session's final state.
 * On a picture, a mask painted in two sessions previews as the first left it, and deleting the
 * second brings back the shape it deleted.
 */
import { expect, type Page, test } from "@playwright/test";
import { ORIENTATION_PNG, orientationPng } from "../../../scripts/seed/synthetic.ts";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import {
  annotate,
  expectSynced,
  openPanel,
  showTask,
  signInWithOtp,
  unlockHere,
  unlockWithDeviceKey,
} from "./helpers.ts";
import { enableViewerHooks, LOCAL_SERVICES_ARGS, viewerHook } from "./viewer.ts";

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });

const manifest = JSON.stringify({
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
      id: "note",
      name: "Note",
      type: "ygg.value.text@1",
      level: "patient",
      config: { maxLength: 200 },
    },
  ],
  settings: { submission: "auto" },
});

const field = (page: Page) =>
  page.locator('[data-guide="task-note"]').getByRole("textbox", { name: "Note" });
/** The note as text, outside annotation mode (where history is). */
const answer = (page: Page) => page.locator('[data-guide="task-note"] [data-guide="field-answer"]');
const sessions = (page: Page) => page.locator('[data-guide="history-session"]');

async function note(project: FreshProject): Promise<string | undefined> {
  const [found] = await project.annotationsOf({ task: "note" });
  return (found?.payload.body as { text?: string } | undefined)?.text;
}

/** One span of annotation mode that writes `text`, left once it is on the server. */
async function session(page: Page, project: FreshProject, text: string): Promise<void> {
  await annotate(page);
  await field(page).fill(text);
  await expect.poll(() => note(project), { timeout: 30_000 }).toBe(text);
  await expectSynced(page);
  await page.locator('[data-guide="view-mode"]').click();
  await expect(page.locator('[data-guide="workspace"][data-annotating]')).toHaveCount(0);
}

test("history: delete a session, restore an earlier one", async ({ page }) => {
  const { project, sites } = await FreshProject.createActive("history", manifest, ["Modena"]);
  const { patient } = await project.createSeries(
    sites.get("Modena") ?? "",
    "HIST-001",
    "ct",
    "ygg.volume@1",
  );
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(`/projects/${project.id}/workspace?item=${patient}`);
  await unlockHere(page);
  await openPanel(page, "answers");
  await expect(page.locator('[data-guide="task-note"]')).toBeVisible({ timeout: 30_000 });
  await openPanel(page, "history");
  await expect(page.locator('[data-guide="history-empty"]')).toBeVisible();

  await session(page, project, "first");
  await session(page, project, "second");
  await expect(sessions(page)).toHaveCount(2, { timeout: 30_000 });
  // Both ended: the newest can be deleted; the one before was changed again since.
  const newest = sessions(page).first();
  await expect(newest.locator('[data-guide="history-delete"]')).toBeVisible({ timeout: 30_000 });
  await expect(sessions(page).nth(1).locator('[data-guide="history-delete"]')).toHaveCount(0);
  await newest.locator('[data-guide="history-preview"]').click();
  await expect(newest.locator('[data-guide="history-preview"]')).toHaveAccessibleName(
    "Hide preview",
  );
  // The previewed session's answers show as text, as it left them.
  await expect(
    newest.locator('[data-guide="history-answers"] [data-guide="field-answer"]'),
  ).toHaveText("second");
  await expectNoViolations(page);

  // Delete the newest: the note goes back to its state before it; the session stays, deleted.
  await newest.locator('[data-guide="history-delete"]').click();
  await page.locator('[data-guide="history-delete-confirm"]').click();
  await expect(newest.locator('[data-guide="history-discarded"]')).toBeVisible({
    timeout: 30_000,
  });
  await openPanel(page, "answers");
  await expect(answer(page)).toHaveText("first");
  await expect.poll(() => note(project), { timeout: 30_000 }).toBe("first");
  await openPanel(page, "history");

  // Another session, then the first one's state restored.
  await session(page, project, "third");
  await expect(sessions(page)).toHaveCount(3, { timeout: 30_000 });
  const first = sessions(page).last();
  await first.locator('[data-guide="history-restore"]').click();
  await expect.poll(() => note(project), { timeout: 30_000 }).toBe("first");
  await openPanel(page, "answers");
  await expect(answer(page)).toHaveText("first", { timeout: 30_000 });
  // The restored note is the reader's again: annotating changes it on top.
  await session(page, project, "fourth");
  await expect(answer(page)).toHaveText("fourth");
});

const PICTURE = JSON.stringify({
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
      type: "ygg.segmentation.labelmap@1",
      level: "asset",
      modality: "photo",
      config: { labels: [{ id: "lesion", name: "Lesion", color: "#E5484D" }] },
    },
    {
      id: "line",
      name: "Line",
      type: "ygg.geometry.line@1",
      level: "asset",
      modality: "photo",
      config: { labels: [{ id: "mark", name: "Mark", color: "#30A46C" }] },
    },
  ],
  settings: { submission: "auto" },
});

/** The reader's line on screen: one shape of the task, or none. */
const lines = (page: Page) =>
  page.locator(
    '[data-guide="shape-overlay"][data-view="stack"] [data-guide="shape"][data-task="line"]',
  );

test("history: a mask over two sessions previewed, a deleted shape brought back", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.addInitScript(enableViewerHooks);
  const { project, sites } = await FreshProject.createActive("history-masks", PICTURE, ["Modena"]);
  const { width, height } = ORIENTATION_PNG;
  const { series } = await project.createSeries(
    sites.get("Modena") ?? "",
    "HIST-002",
    "photo",
    "ygg.image2d@1",
  );
  await project.uploadAsset(series, orientationPng(), {
    kind: "asset",
    format: "png",
    mediaType: "image/png",
    image: { width, height },
  });
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(`/projects/${project.id}/workspace?item=${series}`);
  await unlockHere(page);
  await expect(page.locator('[data-guide="stack-viewer"]')).toHaveAttribute("data-state", "ready", {
    timeout: 30_000,
  });
  const hook = viewerHook(page, series);
  const painted = async (pixel: [number, number]) => (await hook.labelmapImage(pixel))[3] > 0;
  const paint = async (pixel: [number, number]) => {
    const label = page.locator('[data-guide="task-lesion"] [data-guide="labelmap-label-lesion"]');
    if (!(await label.isVisible())) await showTask(page, "Lesion mask");
    if ((await label.getAttribute("aria-checked")) !== "true") await label.click();
    // The brush's modes are the toolbar's toggles.
    const brush = page.locator('[data-guide="palette-brush-brush"]');
    if ((await brush.getAttribute("aria-pressed")) !== "true") await brush.click();
    const [x, y] = await hook.clientPointOfImage(pixel);
    await page.mouse.move(x, y);
    await expect(page.locator('[data-guide="labelmap-brush"]').first()).toBeVisible();
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(() => painted(pixel)).toBe(true);
    // The brush goes down, so the next click does not paint.
    await page.keyboard.press("Escape");
  };
  const leave = async () => {
    await expectSynced(page);
    await page.locator('[data-guide="view-mode"]').click();
    await expect(page.locator('[data-guide="workspace"][data-annotating]')).toHaveCount(0);
  };
  const first: [number, number] = [10, 10];
  const second: [number, number] = [40, 20];

  // The first session paints a mask and draws a line.
  await annotate(page);
  await paint(first);
  await showTask(page, "Line");
  await page.locator('[data-guide="workspace-viewer"]').hover();
  await page.keyboard.press("d");
  for (const pixel of [
    [5, height - 5],
    [30, height - 5],
  ] as [number, number][]) {
    const [x, y] = await hook.clientPointOfImage(pixel);
    await page.mouse.click(x, y);
  }
  await expect(lines(page)).toHaveCount(1);
  await leave();

  // The second paints more and deletes the line.
  await annotate(page);
  await paint(second);
  await showTask(page, "Line");
  await page.locator('[data-guide="task-line"] [data-guide="shape-clear"]').click();
  await page.locator('[data-guide="shape-clear-confirm"]').click();
  await expect(lines(page)).toHaveCount(0);
  await leave();
  await openPanel(page, "history");
  await expect(sessions(page)).toHaveCount(2, { timeout: 30_000 });
  await expect(lines(page)).toHaveCount(0);

  // The panels moved the viewer's edges while the image kept its zoom and centre: fitted again
  // (Reset), so the strokes are on screen.
  await page.locator('[data-guide="workspace-viewer"]').hover();
  await page.keyboard.press("r");
  await expect.poll(() => painted(second)).toBe(true);
  // The first session's preview: its mask without the later stroke, and its line.
  const older = sessions(page).nth(1);
  await older.locator('[data-guide="history-preview"]').click();
  await expect(older.locator('[data-guide="history-preview"]')).toHaveAccessibleName(
    "Hide preview",
  );
  await expect.poll(() => painted(second)).toBe(false);
  // The previewed mask is read from the server: it shows once read.
  await expect.poll(() => painted(first), { timeout: 15_000 }).toBe(true);
  await expect(lines(page)).toHaveCount(1);
  await older.locator('[data-guide="history-preview"]').click();
  await expect.poll(() => painted(second)).toBe(true);

  // Deleting the second session brings the line back and takes the stroke away.
  const newest = sessions(page).first();
  await expect(newest.locator('[data-guide="history-delete"]')).toBeVisible({ timeout: 30_000 });
  await newest.locator('[data-guide="history-delete"]').click();
  await page.locator('[data-guide="history-delete-confirm"]').click();
  await expect(newest.locator('[data-guide="history-discarded"]')).toBeVisible({
    timeout: 30_000,
  });
  await expect(lines(page)).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => painted(second), { timeout: 30_000 }).toBe(false);
  expect(await painted(first)).toBe(true);
  const live = await project.annotationsOf({ task: "line" });
  expect(live.filter(({ row }) => row.deletedAt === null)).toHaveLength(1);
});
