/**
 * Context binding (YGG1 1.1, review finding M2): a row's metadata is bound to the parent
 * its writer saw. When the operator moves a row in the database, browsers do not show it under
 * its new parent; the worklist says a record could not be verified.
 */
import { expect, test } from "@playwright/test";
import { FreshProject } from "./fresh.ts";
import { operatorSql, signInWithOtp, unlockWithDeviceKey } from "./helpers.ts";

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "ct",
      plugin: "ygg.volume@1",
      name: "CT",
      formats: ["dicom"],
      deid: { profile: "ps3.15-basic" },
      layout: "stack",
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [],
});

test("a series moved to another study through the database is not shown", async ({ page }) => {
  const { project, sites } = await FreshProject.createActive("binding", MANIFEST, ["Modena"]);
  const site = sites.get("Modena") ?? "";
  const moved = await project.createSeries(site, "BIND-001", "ct", "ygg.volume@1");
  const kept = await project.createSeries(site, "BIND-002", "ct", "ygg.volume@1");
  // The operator files BIND-001's series under BIND-002's study.
  operatorSql("UPDATE series SET study_id = %s, updated_at = now() WHERE id = %s", [
    kept.study,
    moved.series,
  ]);

  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.getByRole("link", { name: project.title }).click();
  await page.locator('[data-guide="project-workspace"]').click();
  await expect(page.locator('[data-guide="worklist-unreadable"]')).toHaveText(
    "1 record hidden (unverified).",
  );
  for (const kind of ["patient", "study", "group"]) {
    const collapsed = page.locator(`[data-guide="worklist-${kind}"][aria-expanded="false"]`);
    if (kind === "patient") await expect(collapsed.first()).toBeVisible();
    while ((await collapsed.count()) > 0) await collapsed.first().getByRole("button").click();
  }
  // Both patients are listed (one study each, so no study rows); only BIND-002's own series is.
  await expect(page.locator('[data-guide="worklist-patient"]')).toHaveCount(2);
  await expect(page.locator('[data-guide="worklist-study"]')).toHaveCount(0);
  await expect(page.locator('[data-guide="worklist-series"]')).toHaveCount(1);
});
