import { expect, type Page, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockWithRecoveryCode } from "./helpers.ts";

// Edits after publishing (spec §6, §11; WP-16b): an admin edits the published manifest as the
// next version's draft, sees its changes, and publishes it unless it orphans annotations. Labels,
// options and levels in use are counted by the admin's app, which decrypts the annotations; tasks
// in use are refused by the server.

test.describe.configure({ timeout: 90_000 });

const MANIFEST = `${JSON.stringify(
  {
    manifestVersion: 1,
    modalities: [{ id: "ct", plugin: "ygg.volume@1", name: "CT" }],
    tasks: [
      {
        id: "lesions",
        name: "Lesions",
        type: "ygg.geometry.point@1",
        level: "series",
        modality: "ct",
        config: {
          labels: [
            { id: "nodule", name: "Nodule", color: "#E5484D" },
            { id: "cyst", name: "Cyst", color: "#0091FF" },
          ],
        },
      },
      {
        id: "finding",
        name: "Finding",
        type: "ygg.classification.single@1",
        level: "patient",
        config: {
          options: [
            { id: "present", name: "Present" },
            { id: "absent", name: "Absent" },
            { id: "unsure", name: "Unsure" },
          ],
        },
      },
    ],
  },
  null,
  2,
)}\n`;

async function openManifest(page: Page, project: FreshProject): Promise<void> {
  await page.goto(`/projects/${project.id}`);
  await page.locator('[data-guide="project-manifest"]').click();
  await expect(page.getByRole("heading", { name: `Set up ${project.title}` })).toBeVisible();
}

async function goToStep(page: Page, step: string, heading: string): Promise<void> {
  await page.locator(`[data-guide="wizard-step-${step}"]`).click();
  await expect(page.getByRole("heading", { level: 2, name: heading })).toBeVisible();
}

async function startEditing(page: Page): Promise<void> {
  await page.locator('[data-guide="manifest-start-edit"]').click();
  await expect(page.locator('[data-guide="manifest-discard"]')).toBeVisible();
}

const card = (page: Page, name: string) =>
  page.locator('[data-guide="wizard-task-list"] li[data-guide^="task-"]').filter({
    has: page.getByRole("heading", { name, exact: true }),
  });

test("published manifests are edited as the next version and checked for orphans", async ({
  browser,
}) => {
  const { project, sites } = await FreshProject.createActive("edits", MANIFEST, ["Modena"]);
  const site = sites.get("Modena") ?? "";
  const rows = await project.createSeries(site, "E2E-EDIT-1", "ct", "ygg.volume@1");
  // One label and one option are in use; "cyst", "absent" and "unsure" are not.
  await project.annotate(
    "lesions@1",
    "ygg.geometry.point@1",
    { kind: "series", id: rows.series },
    {
      body: { label: "nodule" },
      selector: { space: "pixel", frame: 0, geometry: { type: "Point", coordinates: [12, 34] } },
    },
  );
  await project.annotate(
    "finding@1",
    "ygg.classification.single@1",
    { kind: "patient", id: rows.patient },
    { body: { choice: "present" } },
  );

  const page = await (await browser.newContext()).newPage();
  await signInWithOtp(page, project.admin.email);
  await unlockWithRecoveryCode(page, project.admin.recoveryCode, { trust: true });
  await openManifest(page, project);

  // Version 1 is shown read-only until an edit starts.
  await goToStep(page, "tasks", "Annotation tasks");
  await expect(page.locator('[data-guide="manifest-edit"]')).toContainText("Version 1");
  await expect(card(page, "Lesions").getByRole("button", { name: "Remove Nodule" })).toBeDisabled();
  await startEditing(page);

  // Removing a label in use is blocked, with the count, and nothing is published.
  await card(page, "Lesions").getByRole("button", { name: "Remove Nodule" }).click();
  await goToStep(page, "review", "Review and publish");
  const changes = page.locator('[data-guide="wizard-changes"]');
  await expect(changes).toContainText("Changes from version 1");
  await expect(changes.locator('[data-guide="changes-tasks"]')).toContainText("Lesions (lesions)");
  await expect(changes.locator('[data-guide="changes-tasks"]')).toContainText("Nodule (nodule)");
  await expectNoViolations(page);
  await page.locator('[data-guide="manifest-publish"]').click();
  const dialog = page.getByRole("alertdialog", { name: "Removal blocked" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-guide="orphan-uses"]')).toContainText(
    "Nodule (nodule): used by 1 annotation",
  );
  await expectNoViolations(page);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.locator('[data-guide="wizard-step-tasks"]')).toContainText("1 problem");
  await goToStep(page, "tasks", "Annotation tasks");
  await expect(card(page, "Lesions").locator('[data-guide="manifest-problems"]')).toContainText(
    "1 annotation uses nodule, so it cannot be removed.",
  );
  expect(
    (
      await project.admin.session.api.GET("/v1/projects/{project_id}/manifests", {
        params: { path: { project_id: project.id } },
      })
    ).data?.map((m) => m.version),
  ).toEqual([1]);

  // Removing an unused label and an unused option publishes version 2.
  await page.locator('[data-guide="manifest-discard"]').click();
  await startEditing(page);
  await card(page, "Lesions").getByRole("button", { name: "Remove Cyst" }).click();
  await card(page, "Finding").getByRole("button", { name: "Remove Unsure" }).click();
  await goToStep(page, "review", "Review and publish");
  await expect(page.locator('[data-guide="changes-tasks"]')).toContainText("Cyst (cyst)");
  await expect(page.locator('[data-guide="changes-tasks"]')).toContainText("Unsure (unsure)");
  await page.locator('[data-guide="manifest-publish"]').click();
  await expect(page.locator('[data-guide="manifest-published"]')).toContainText(
    "Version 2 of the manifest is published and signed.",
  );
  const published = await project.admin.session.api.GET(
    "/v1/projects/{project_id}/manifests/{version}",
    { params: { path: { project_id: project.id, version: 2 } } },
  );
  const tasks = JSON.parse(published.data?.manifest ?? "{}").tasks as {
    config: { labels?: { id: string }[]; options?: { id: string }[] };
  }[];
  expect(tasks[0]?.config.labels?.map((l) => l.id)).toEqual(["nodule"]);
  expect(tasks[1]?.config.options?.map((o) => o.id)).toEqual(["present", "absent"]);

  // Removing a task in use is refused by the server, shown with the task list.
  await startEditing(page);
  await goToStep(page, "tasks", "Annotation tasks");
  await page.getByRole("button", { name: "Remove Finding" }).click();
  await expect(card(page, "Finding")).toHaveCount(0);
  await goToStep(page, "review", "Review and publish");
  await expect(page.locator('[data-guide="changes-tasks"]')).toContainText("Finding (finding)");
  await page.locator('[data-guide="manifest-publish"]').click();
  await expect(page.locator('[data-guide="wizard-publish"]')).toContainText(
    "Refused by the server: 1 annotation use task 'finding'; it cannot be removed.",
  );
  await goToStep(page, "tasks", "Annotation tasks");
  await expect(
    page.locator('[data-guide="wizard-task-list"] > [data-guide="manifest-problems"]'),
  ).toContainText("task 'finding'; it cannot be removed.");
});

// WP-62: clinical form answers are counted like annotations, a code's display and an unused
// task's type are editable, and the server refuses retyping a task that annotations use.
const SNOMED = "http://snomed.info/sct";
const FORMS = `${JSON.stringify(
  {
    manifestVersion: 1,
    modalities: [{ id: "ct", plugin: "ygg.volume@1", name: "CT" }],
    structure: {
      clinicalForm: [
        {
          id: "idh",
          name: "IDH status",
          type: "ygg.classification.single@1",
          config: {
            options: [
              { id: "wildtype", name: "Wild type" },
              { id: "mutant", name: "Mutant" },
              { id: "unknown", name: "Unknown" },
            ],
          },
        },
      ],
    },
    tasks: [
      {
        id: "finding",
        name: "Finding",
        type: "ygg.classification.single@1",
        level: "patient",
        config: {
          options: [
            {
              id: "present",
              name: "Present",
              code: { system: SNOMED, code: "52101004", display: "Present" },
            },
            { id: "absent", name: "Absent" },
          ],
        },
      },
      { id: "notes", name: "Notes", type: "ygg.value.text@1", level: "patient", config: {} },
      { id: "size", name: "Size", type: "ygg.value.text@1", level: "patient", config: {} },
    ],
  },
  null,
  2,
)}\n`;

async function pickType(page: Page, task: string, type: string): Promise<void> {
  await card(page, task).locator('[data-guide="task-type"] button').click();
  await page.getByRole("option", { name: type, exact: true }).click();
}

async function publishedVersion(project: FreshProject, version: number) {
  const published = await project.admin.session.api.GET(
    "/v1/projects/{project_id}/manifests/{version}",
    { params: { path: { project_id: project.id, version } } },
  );
  return JSON.parse(published.data?.manifest ?? "{}") as {
    tasks: { id: string; type: string; config: { options?: { code?: { display?: string } }[] } }[];
  };
}

test("form answers block removals; code displays and unused task types are editable", async ({
  browser,
}) => {
  const { project, sites } = await FreshProject.createActive("form-edits", FORMS, ["Modena"]);
  const rows = await project.createSeries(
    sites.get("Modena") ?? "",
    "E2E-FORM-1",
    "ct",
    "ygg.volume@1",
    { idh: { choice: "unknown" } },
  );
  await project.annotate(
    "finding@1",
    "ygg.classification.single@1",
    { kind: "patient", id: rows.patient },
    { body: { choice: "present" } },
  );

  const page = await (await browser.newContext()).newPage();
  await signInWithOtp(page, project.admin.email);
  await unlockWithRecoveryCode(page, project.admin.recoveryCode, { trust: true });
  await openManifest(page, project);

  // Removing a form option a patient answered is blocked with its count.
  await goToStep(page, "structure", "Data structure");
  await startEditing(page);
  const idh = page.locator('[data-guide="form-field-0"]');
  await idh.getByRole("button", { name: "Remove Unknown" }).click();
  await goToStep(page, "review", "Review and publish");
  await page.locator('[data-guide="manifest-publish"]').click();
  const dialog = page.getByRole("alertdialog", { name: "Removal blocked" });
  await expect(dialog.locator('[data-guide="orphan-uses"]')).toContainText("IDH status");
  await expect(dialog.locator('[data-guide="orphan-uses"]')).toContainText(
    "Unknown (unknown): answered by 1 patient",
  );
  await expectNoViolations(page);
  await dialog.getByRole("button", { name: "Close" }).click();
  await goToStep(page, "structure", "Data structure");
  await expect(idh.locator('[data-guide="manifest-problems"]')).toContainText(
    "1 patient answered unknown, so it cannot be removed.",
  );
  await page.locator('[data-guide="manifest-discard"]').click();

  // A code's display, and the type of a task no annotation uses, publish as version 2; the
  // type of a task in use cannot be picked.
  await startEditing(page);
  await goToStep(page, "tasks", "Annotation tasks");
  const display = card(page, "Finding").getByRole("textbox", { name: "Code display" });
  await display.fill("Finding present");
  await expect(card(page, "Finding").locator('[data-guide="task-type"] button')).toBeDisabled();
  await expect(card(page, "Finding")).toContainText(
    "Annotations use this task, so its type cannot change.",
  );
  await pickType(page, "Notes", "Number");
  await expectNoViolations(page);
  await goToStep(page, "review", "Review and publish");
  await page.locator('[data-guide="manifest-publish"]').click();
  await expect(page.locator('[data-guide="manifest-published"]')).toContainText(
    "Version 2 of the manifest is published and signed.",
  );
  const v2 = await publishedVersion(project, 2);
  expect(v2.tasks[0]?.config.options?.[0]?.code?.display).toBe("Finding present");
  expect(v2.tasks.map((t) => t.type)).toEqual([
    "ygg.classification.single@1",
    "ygg.value.number@1",
    "ygg.value.text@1",
  ]);

  // A task retyped while unused, then annotated before publishing: the server refuses it.
  await startEditing(page);
  await goToStep(page, "tasks", "Annotation tasks");
  await pickType(page, "Size", "Number");
  await project.annotate(
    "size@2",
    "ygg.value.text@1",
    { kind: "patient", id: rows.patient },
    { body: { text: "small" } },
  );
  await goToStep(page, "review", "Review and publish");
  await page.locator('[data-guide="manifest-publish"]').click();
  await expect(page.locator('[data-guide="wizard-publish"]')).toContainText(
    "Refused by the server: 1 annotation use task 'size'; its type cannot change.",
  );
  await goToStep(page, "tasks", "Annotation tasks");
  await expect(card(page, "Size").locator('[data-guide="task-type"]')).toContainText(
    "its type cannot change.",
  );
});
