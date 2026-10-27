/**
 * An item's history (spec §12): the annotation sessions that changed it, in view mode. A member
 * deletes one of their sessions (its work reverted, the session kept and marked deleted) and
 * restores an earlier session's final state.
 */
import { expect, type Page, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import {
  annotate,
  expectSynced,
  signInWithOtp,
  unlockHere,
  unlockWithDeviceKey,
} from "./helpers.ts";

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
  await page.locator('[data-guide="exit-annotate"]').click();
  await expect(page.locator('[data-guide="annotate-mode"]')).toBeVisible();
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
  await expect(page.locator('[data-guide="task-note"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-guide="history-empty"]')).toBeVisible();

  await session(page, project, "first");
  await session(page, project, "second");
  await expect(sessions(page)).toHaveCount(2, { timeout: 30_000 });
  // Both ended: the newest can be deleted; the one before was changed again since.
  const newest = sessions(page).first();
  await expect(newest.locator('[data-guide="history-delete"]')).toBeVisible({ timeout: 30_000 });
  await expect(sessions(page).nth(1).locator('[data-guide="history-delete"]')).toHaveCount(0);
  await newest.locator('[data-guide="history-preview"]').click();
  await expect(newest.locator('[data-guide="history-preview"]')).toHaveText("Hide preview");
  await expectNoViolations(page);

  // Delete the newest: the note goes back to its state before it; the session stays, deleted.
  await newest.locator('[data-guide="history-delete"]').click();
  await page.locator('[data-guide="history-delete-confirm"]').click();
  await expect(newest.locator('[data-guide="history-discarded"]')).toBeVisible({
    timeout: 30_000,
  });
  await expect(answer(page)).toHaveText("first");
  await expect.poll(() => note(project), { timeout: 30_000 }).toBe("first");

  // Another session, then the first one's state restored.
  await session(page, project, "third");
  await expect(sessions(page)).toHaveCount(3, { timeout: 30_000 });
  const first = sessions(page).last();
  await first.locator('[data-guide="history-restore"]').click();
  await expect(answer(page)).toHaveText("first", { timeout: 30_000 });
  await expect.poll(() => note(project), { timeout: 30_000 }).toBe("first");
  // The restored note is the reader's again: annotating changes it on top.
  await session(page, project, "fourth");
  await expect(answer(page)).toHaveText("fourth");
});
