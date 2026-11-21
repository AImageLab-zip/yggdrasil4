import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { epochSecret, ready } from "@yggdrasil/crypto";
import { expectNoViolations } from "./axe.ts";
import { FreshProject, openRowMeta } from "./fresh.ts";
import { signInWithOtp, unlockWithDeviceKey } from "./helpers.ts";

// Annotation migration on manifest edits: on a project with seed-demo's manifest, the admin
// removes the Sex option "Male" by mapping it to a new option, and a Landmarks label in use by
// archiving its annotation; one publication migrates the answers and archives the annotation,
// which the Archive page then shows. (A fresh project, not seed-demo itself: other specs, run in
// parallel, filter seed-demo's patients by "Male".)

test.describe.configure({ timeout: 120_000 });

const SEED = readFileSync(new URL("../../../scripts/seed/manifest.json", import.meta.url), "utf8");

test("removing a used option maps the answers, removing a used label archives", async ({
  browser,
}) => {
  const { project, sites } = await FreshProject.createActive("migration", SEED, ["Modena"]);
  const site = sites.get("Modena") ?? "";
  const one = await project.createSeries(site, "MIG-001", "ct", "ygg.volume@1", {
    sex: { choice: "male" },
  });
  await project.createSeries(site, "MIG-002", "ct", "ygg.volume@1", { sex: { choice: "male" } });
  await project.createSeries(site, "MIG-003", "ct", "ygg.volume@1", {
    sex: { choice: "female" },
  });
  const landmark = await project.annotate(
    "landmarks@1",
    "ygg.geometry.point@1",
    { kind: "series", id: one.series },
    {
      body: { label: "spine" },
      selector: { space: "pixel", frame: 0, geometry: { type: "Point", coordinates: [3, 4] } },
    },
  );

  const page = await (await browser.newContext()).newPage();
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(`/projects/${project.id}`);
  await page.locator('[data-guide="project-manifest"]').click();
  await page.locator('[data-guide="manifest-start-edit"]').click();
  await expect(page.locator('[data-guide="manifest-discard"]')).toBeVisible();

  // Sex: a new option "Man" (ID man), then "Male" removed.
  await page.locator('[data-guide="wizard-step-structure"]').click();
  const sex = page.locator('[data-guide="form-field-0"]');
  await sex.getByRole("button", { name: "Add", exact: true }).click();
  // The field's own name and ID, then one pair per option.
  await expect(sex.getByRole("textbox", { name: "Name" })).toHaveCount(4);
  await sex.getByRole("textbox", { name: "Name" }).nth(3).fill("Man");
  await sex.getByRole("textbox", { name: "ID" }).nth(3).fill("man");
  await sex.getByRole("button", { name: "Remove Male" }).click();

  // Landmarks: the label "Spine" removed.
  await page.locator('[data-guide="wizard-step-tasks"]').click();
  await page
    .locator('[data-guide^="task-row-"]')
    .filter({ has: page.getByText("Landmarks", { exact: true }) })
    .click();
  await page
    .locator('[data-guide="wizard-task-list"] section[data-guide^="task-"]')
    .filter({ has: page.getByRole("heading", { name: "Landmarks", exact: true }) })
    .getByRole("button", { name: "Remove Spine" })
    .click();

  await page.locator('[data-guide="wizard-step-review"]').click();
  await page.locator('[data-guide="manifest-publish"]').click();
  await page.locator('[data-guide="manifest-publish-confirm"]').click();
  const dialog = page.getByRole("dialog", { name: "Migrate annotations" });
  const groups = dialog.locator('[data-guide="migration-groups"]');
  await expect(groups).toContainText("Male (male): 2 patients' answers");
  await expect(groups).toContainText("Spine (spine): 1 annotation");
  await dialog.getByRole("button", { name: "What to do with Male" }).click();
  await page.getByRole("option", { name: "Map to Man (man)" }).click();
  await expectNoViolations(page);
  await dialog.locator('[data-guide="migration-publish"]').click();
  await expect(page.locator('[data-guide="manifest-published"]')).toContainText(
    "Version 2 is live and published.",
  );

  // The answers are migrated: what was "male" is "man"; "female" is untouched.
  await ready();
  if (!project.epoch) throw new Error("no epoch key");
  const secret = await epochSecret(project.id, project.epoch);
  const listed = await project.admin.session.api.GET("/v1/projects/{project_id}/patients", {
    params: { path: { project_id: project.id } },
  });
  const answers = Object.fromEntries(
    (listed.data?.items ?? []).map((row) => {
      const meta = openRowMeta(project.id, secret, "patient", row);
      return [meta.pseudonym, meta.form?.sex?.choice];
    }),
  );
  expect(answers).toEqual({ "MIG-001": "man", "MIG-002": "man", "MIG-003": "female" });

  // The landmark is archived: no longer live, listed as archived by version 2.
  const live = await project.annotationsOf({ seriesId: one.series });
  expect(live.map(({ row }) => row.id)).not.toContain(landmark);
  const archived = await project.admin.session.api.GET("/v1/projects/{project_id}/annotations", {
    params: { path: { project_id: project.id }, query: { archived: true } },
  });
  expect(archived.data?.items.map((a) => [a.id, a.archived?.manifestVersion])).toEqual([
    [landmark, 2],
  ]);

  // The Releases page's archive shows it, read in this browser under its version.
  await page.goto(`/projects/${project.id}`);
  await page.locator('[data-guide="project-releases"]').click();
  await page.locator('[data-guide="releases-view-archive"]').click();
  const table = page.getByRole("grid", { name: "Archived annotations" });
  await expect(table.getByRole("row").nth(1)).toContainText("MIG-001");
  await expect(table.getByRole("row").nth(1)).toContainText("Landmarks (version 1)");
  // The current manifest no longer names the label: its ID shows.
  await expect(table.getByRole("row").nth(1)).toContainText("spine");
  await expect(table.getByRole("row").nth(1)).toContainText("By version 2");
  await expect(page.getByText("No archived answers.")).toBeVisible();
  await expectNoViolations(page);
});
