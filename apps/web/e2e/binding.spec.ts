/**
 * Context binding (YGG1 1.1, WP-47, review finding M2): a row's metadata is bound to the parent
 * its writer saw. When the operator moves a row in the database, browsers do not show it under
 * its new parent; the worklist says a record could not be verified.
 */
import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { apiEnv } from "./env.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockWithRecoveryCode } from "./helpers.ts";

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

const root = new URL("../../..", import.meta.url).pathname;

/** Runs one SQL statement on the E2E database, as an operator with database access could. */
function operatorSql(statement: string, params: readonly string[]): void {
  const script =
    "import json, sys, psycopg\n" +
    "with psycopg.connect(sys.argv[1]) as db:\n" +
    "    db.execute(sys.argv[2], json.loads(sys.argv[3]))\n";
  const url = apiEnv.YGG_DATABASE_URL ?? "";
  execFileSync("uv", ["run", "python", "-c", script, url, statement, JSON.stringify(params)], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });
}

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
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  await page.getByRole("link", { name: project.title }).click();
  await page.locator('[data-guide="project-workspace"]').click();
  await expect(page.locator('[data-guide="worklist-unreadable"]')).toHaveText(
    "1 record could not be decrypted or verified and is not listed.",
  );
  for (const kind of ["patient", "study"]) {
    const collapsed = page.locator(`[data-guide="worklist-${kind}"][aria-expanded="false"]`);
    await expect(collapsed.first()).toBeVisible();
    while ((await collapsed.count()) > 0) await collapsed.first().getByRole("button").click();
  }
  // Both patients and studies are listed; only BIND-002's own series is.
  await expect(page.locator('[data-guide="worklist-patient"]')).toHaveCount(2);
  await expect(page.locator('[data-guide="worklist-study"]')).toHaveCount(2);
  await expect(page.locator('[data-guide="worklist-series"]')).toHaveCount(1);
});
