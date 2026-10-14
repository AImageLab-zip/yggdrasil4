/**
 * Annotation signatures (WP-100, YGG1 1.7 §6.5): every member's revision is signed by whoever
 * wrote it. Two annotators each answer one patient; the operator then changes, in the database,
 * who the second answer belongs to, naming the first annotator. In review mode the admin sees the
 * honest answer as it is, and the forged one marked "Author not verified", which cannot be
 * accepted.
 */
import { expect, type Page, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { Account, FreshProject } from "./fresh.ts";
import {
  operatorSql,
  signInWithOtp,
  uniqueEmail,
  unlockHere,
  unlockWithDeviceKey,
} from "./helpers.ts";

const MANIFEST = JSON.stringify({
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
      id: "grade",
      name: "Grade",
      type: "ygg.classification.single@1",
      level: "patient",
      required: true,
      config: {
        options: [
          { id: "low", name: "Low" },
          { id: "high", name: "High" },
        ],
      },
    },
  ],
});

test.describe.configure({ mode: "serial" });

let project: FreshProject;
let honest = "";
let forged = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const created = await FreshProject.createActive("signatures", MANIFEST, ["Modena"]);
  project = created.project;
  const site = created.sites.get("Modena") ?? "";
  ({ patient: honest } = await project.createSeries(site, "SIGN-001", "ct", "ygg.volume@1"));
  ({ patient: forged } = await project.createSeries(site, "SIGN-002", "ct", "ygg.volume@1"));
  const first = await Account.create(uniqueEmail("signer-1"));
  const second = await Account.create(uniqueEmail("signer-2"));
  await project.admit(first, "annotator");
  await project.admit(second, "annotator");
  const target = (id: string) => ({ kind: "patient" as const, id });
  const payload = { body: { choice: "high" } };
  const type = "ygg.classification.single@1";
  await project.annotate("grade@1", type, target(honest), payload, [], first);
  const theirs = await project.annotate("grade@1", type, target(forged), payload, [], second);
  // The operator attributes the second annotator's answer to the first.
  operatorSql("UPDATE annotations SET author_user_id = %s, updated_at = now() WHERE id = %s", [
    first.userId,
    theirs,
  ]);
});

async function review(page: Page, patient: string): Promise<void> {
  await page.goto(`/projects/${project.id}/workspace?item=${patient}`);
  await unlockHere(page);
  await expect(page.locator('[data-guide="task-grade"]')).toBeVisible({ timeout: 30_000 });
  await page.locator('[data-guide="task-mode"]').getByText("Review", { exact: true }).click();
  await expect(page.locator('[data-guide="review-item"]')).toHaveCount(1, { timeout: 30_000 });
}

test("a forged author is flagged in review and cannot be accepted", async ({ page }) => {
  test.setTimeout(120_000);
  page.on("pageerror", (error) => {
    throw error;
  });
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);

  await review(page, honest);
  const item = page.locator('[data-guide="review-item"]');
  await expect(item.getByRole("radio", { name: "High" })).toBeChecked();
  await expect(item.locator('[data-guide="annotation-author-unverified"]')).toHaveCount(0);
  await expect(item.locator('[data-guide="review-accept"]')).toBeEnabled();

  await review(page, forged);
  await expect(item.locator('[data-guide="annotation-author-unverified"]')).toHaveText(
    "Author not verified",
  );
  await expect(item.locator('[data-guide="annotation-author-problem"]')).toHaveText(
    // The author is part of what is signed (YGG1 1.7 §6.5): the relabelled row fails it.
    "This revision's signature does not verify against the project's key log. It cannot be accepted.",
  );
  // The content still shows; only its author is in doubt.
  await expect(item.getByRole("radio", { name: "High" })).toBeChecked();
  await expect(item.locator('[data-guide="review-accept"]')).toBeDisabled();
  await expect(item.locator('[data-guide="review-reject"]')).toBeEnabled();
  await expectNoViolations(page);
});
