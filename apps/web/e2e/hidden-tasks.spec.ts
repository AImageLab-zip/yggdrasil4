/**
 * Drafts of tasks hidden by show-if (spec §6, WP-62): a reader answers a task that a condition
 * reveals, then changes the answer the condition reads, which hides it. Submitting the section
 * deletes the hidden task's draft, so only the visible answers stay, submitted.
 */
import { expect, test } from "@playwright/test";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockWithRecoveryCode } from "./helpers.ts";

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [{ id: "ct", plugin: "ygg.volume@1", name: "CT" }],
  tasks: [
    {
      id: "finding",
      name: "Finding",
      type: "ygg.classification.single@1",
      level: "patient",
      config: {
        options: [
          { id: "normal", name: "Normal" },
          { id: "lesion", name: "Lesion" },
        ],
      },
    },
    {
      id: "description",
      name: "Lesion description",
      type: "ygg.value.text@1",
      level: "patient",
      config: { maxLength: 200 },
      showIf: { op: "eq", ref: "finding", value: "lesion" },
    },
  ],
});

test("submitting a section deletes the drafts of the tasks it hides", async ({ page }) => {
  const { project, sites } = await FreshProject.createActive("hidden", MANIFEST, ["Modena"]);
  const { patient } = await project.createSeries(
    sites.get("Modena") ?? "",
    "HIDE-001",
    "ct",
    "ygg.volume@1",
  );
  await signInWithOtp(page, project.admin.email);
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  await page.goto(`/projects/${project.id}/workspace?item=${patient}`);
  await page.getByRole("textbox", { name: "Recovery code" }).fill(project.admin.recoveryCode);
  await page.getByRole("button", { name: "Unlock with recovery code" }).click();
  await page.getByRole("button", { name: "Not now" }).click();

  const finding = page.locator('[data-guide="task-finding"]');
  await finding.getByText("Lesion", { exact: true }).click({ timeout: 30_000 });
  const description = page.getByRole("textbox", { name: "Lesion description" });
  await description.fill("a hidden draft");
  const saved = page.locator('[data-guide="save-state"]');
  await expect(saved).toHaveText("All changes saved.", { timeout: 30_000 });
  // Both answers are drafts on the server.
  const statuses = async () =>
    Object.fromEntries(
      (await project.annotationsOf({ patientId: patient })).map(({ row }) => [
        row.task.split("@")[0],
        row.status,
      ]),
    );
  await expect.poll(statuses).toEqual({ finding: "draft", description: "draft" });

  // "Normal" hides the description; submitting leaves only the finding, submitted.
  await finding.getByText("Normal", { exact: true }).click();
  await expect(description).toHaveCount(0);
  await page.locator('[data-guide="submit-tasks"]').click();
  await expect.poll(statuses, { timeout: 20_000 }).toEqual({ finding: "submitted" });
  const [answer] = await project.annotationsOf({ patientId: patient });
  expect(answer?.payload.body).toEqual({ choice: "normal" });
});
