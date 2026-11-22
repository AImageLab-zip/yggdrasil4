import { expect, type Page, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockWithDeviceKey } from "./helpers.ts";

// Edits after publishing (spec §6, §11): an admin edits the published manifest as the
// next version's draft, sees its changes, and publishes it. What annotations or answers use is
// found by the admin's app, which decrypts them, and migrated or archived in the same publication;
// the server refuses a version that would still orphan annotations.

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
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
}

async function goToStep(page: Page, step: string, heading: string): Promise<void> {
  await page.locator(`[data-guide="wizard-step-${step}"]`).click();
  await expect(page.getByRole("heading", { level: 2, name: heading })).toBeVisible();
}

async function startEditing(page: Page): Promise<void> {
  await page.locator('[data-guide="manifest-start-edit"]').click();
  await expect(page.locator('[data-guide="manifest-discard"]')).toBeVisible();
}

const taskRow = (page: Page, name: string) =>
  page.locator('[data-guide^="task-row-"]').filter({ has: page.getByText(name, { exact: true }) });

/** Selects the task named `name` in the list and returns its editor. */
async function card(page: Page, name: string) {
  await taskRow(page, name).click();
  const editor = page
    .locator('[data-guide="wizard-task-list"] section[data-guide^="task-"]')
    .filter({
      has: page.getByRole("heading", { name, exact: true }),
    });
  await expect(editor).toBeVisible();
  return editor;
}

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
  await unlockWithDeviceKey(page, project.admin.device);
  await openManifest(page, project);

  // Version 1 is shown read-only until an edit starts.
  await goToStep(page, "tasks", "Annotation tasks");
  await expect(page.locator('[data-guide="manifest-edit"]')).toContainText("Version 1");
  await expect(
    (await card(page, "Lesions")).getByRole("button", { name: "Remove Nodule" }),
  ).toBeDisabled();
  // Its help stays open to read.
  await page.getByRole("button", { name: "About Tasks" }).click();
  await expect(page.getByRole("dialog", { name: "Tasks" })).toBeVisible();
  await page.keyboard.press("Escape");
  await startEditing(page);
  // The draft autosaves: nothing says there is one until a change waits to be published.
  const edit = page.locator('[data-guide="manifest-edit"]');
  await expect(edit).not.toContainText("draft");
  await expect(edit.locator('[data-guide="manifest-to-publish-count"]')).toHaveCount(0);
  await expect(page.locator('[data-guide="wizard-draft-here"]')).toHaveCount(0);

  // Removing a label in use opens the migration dialog with the count; cancelling it publishes
  // nothing.
  await (await card(page, "Lesions")).getByRole("button", { name: "Remove Nodule" }).click();
  await expect(edit.locator('[data-guide="manifest-to-publish-count"]')).toHaveText(
    "1 change to publish",
  );
  await goToStep(page, "review", "Review and publish");
  const changes = page.locator('[data-guide="wizard-changes"]');
  await expect(changes).toContainText("Changes from version 1");
  await expect(changes.locator('[data-guide="changes-tasks"]')).toContainText("Lesions (lesions)");
  await expect(changes.locator('[data-guide="changes-tasks"]')).toContainText("Nodule (nodule)");
  await expectNoViolations(page);
  await page.locator('[data-guide="manifest-publish"]').click();
  await page.locator('[data-guide="manifest-publish-confirm"]').click();
  const dialog = page.getByRole("dialog", { name: "Migrate annotations" });
  await expect(dialog.locator('[data-guide="migration-groups"]')).toContainText(
    "Nodule (nodule): 1 annotation",
  );
  await expectNoViolations(page);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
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
  await goToStep(page, "tasks", "Annotation tasks");
  await (await card(page, "Lesions")).getByRole("button", { name: "Remove Cyst" }).click();
  await (await card(page, "Finding")).getByRole("button", { name: "Remove Unsure" }).click();
  await goToStep(page, "review", "Review and publish");
  await expect(page.locator('[data-guide="changes-tasks"]')).toContainText("Cyst (cyst)");
  await expect(page.locator('[data-guide="changes-tasks"]')).toContainText("Unsure (unsure)");
  await page.locator('[data-guide="manifest-publish"]').click();
  await page.locator('[data-guide="manifest-publish-confirm"]').click();
  await expect(page.locator('[data-guide="manifest-published"]')).toContainText(
    "Version 2 is live and published.",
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

  // Removing a task in use archives its annotations. One written after the survey makes the
  // server refuse the version as checked on stale data; checking again archives both.
  await startEditing(page);
  await goToStep(page, "tasks", "Annotation tasks");
  await (await card(page, "Finding")).getByRole("button", { name: "Remove Finding" }).click();
  await expect(taskRow(page, "Finding")).toHaveCount(0);
  await goToStep(page, "review", "Review and publish");
  await expect(page.locator('[data-guide="changes-tasks"]')).toContainText("Finding (finding)");
  await page.locator('[data-guide="manifest-publish"]').click();
  await page.locator('[data-guide="manifest-publish-confirm"]').click();
  await expect(dialog.locator('[data-guide="migration-groups"]')).toContainText(
    "Removed: 1 annotation is archived",
  );
  const late = await project.createSeries(site, "E2E-EDIT-2", "ct", "ygg.volume@1");
  await project.annotate(
    "finding@2",
    "ygg.classification.single@1",
    { kind: "patient", id: late.patient },
    { body: { choice: "absent" } },
  );
  await dialog.locator('[data-guide="migration-publish"]').click();
  // The server sees that the survey is out of date (`survey-stale`).
  await expect(dialog).toContainText("written or revised since they were checked");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await page.locator('[data-guide="manifest-publish"]').click();
  await page.locator('[data-guide="manifest-publish-confirm"]').click();
  await expect(dialog.locator('[data-guide="migration-groups"]')).toContainText(
    "Removed: 2 annotations are archived",
  );
  await dialog.locator('[data-guide="migration-publish"]').click();
  await expect(page.locator('[data-guide="manifest-published"]')).toContainText(
    "Version 3 is live and published.",
  );
  const archived = await project.admin.session.api.GET("/v1/projects/{project_id}/annotations", {
    params: { path: { project_id: project.id }, query: { archived: true } },
  });
  expect(archived.data?.items.map((a) => [a.task, a.archived?.manifestVersion])).toEqual([
    ["finding@1", 3],
    ["finding@2", 3],
  ]);
});

// Clinical form answers are found like annotations (and mapped), a code's display
// and an unused task's type are editable, and retyping a task in use archives its annotations.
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
  await (await card(page, task)).locator('[data-guide="task-type"] button').click();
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

test("form answers are mapped; code displays and unused task types are editable", async ({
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
  await unlockWithDeviceKey(page, project.admin.device);
  await openManifest(page, project);

  // Removing a form option a patient answered offers to map the answer; mapped, it publishes.
  await goToStep(page, "structure", "Data structure");
  await startEditing(page);
  const idh = page.locator('[data-guide="form-field-0"]');
  await idh.getByRole("button", { name: "Remove Unknown" }).click();
  await goToStep(page, "review", "Review and publish");
  await page.locator('[data-guide="manifest-publish"]').click();
  await page.locator('[data-guide="manifest-publish-confirm"]').click();
  const dialog = page.getByRole("dialog", { name: "Migrate annotations" });
  await expect(dialog.locator('[data-guide="migration-groups"]')).toContainText("IDH status");
  await expect(dialog.locator('[data-guide="migration-groups"]')).toContainText(
    "Unknown (unknown): 1 patient's answer",
  );
  await dialog.locator('[data-guide="migration-choice"] button').click();
  await page.getByRole("option", { name: "Map to Wild type (wildtype)" }).click();
  await expectNoViolations(page);
  await dialog.locator('[data-guide="migration-publish"]').click();
  await expect(page.locator('[data-guide="manifest-published"]')).toContainText(
    "Version 2 is live and published.",
  );

  // A code's display, and the type of a task no annotation uses, publish as version 3; the
  // type of a task in use cannot be picked.
  await startEditing(page);
  await goToStep(page, "tasks", "Annotation tasks");
  const display = (await card(page, "Finding")).getByRole("textbox", { name: "Code display" });
  await display.fill("Finding present");
  await expect(
    (await card(page, "Finding")).locator('[data-guide="task-type"] button'),
  ).toBeDisabled();
  await expect(await card(page, "Finding")).toContainText(
    "Annotations use this task, so its type cannot change.",
  );
  await pickType(page, "Notes", "Number");
  await expectNoViolations(page);
  await goToStep(page, "review", "Review and publish");
  await page.locator('[data-guide="manifest-publish"]').click();
  await page.locator('[data-guide="manifest-publish-confirm"]').click();
  await expect(page.locator('[data-guide="manifest-published"]')).toContainText(
    "Version 3 is live and published.",
  );
  const v2 = await publishedVersion(project, 3);
  expect(v2.tasks[0]?.config.options?.[0]?.code?.display).toBe("Finding present");
  expect(v2.tasks.map((t) => t.type)).toEqual([
    "ygg.classification.single@1",
    "ygg.value.number@1",
    "ygg.value.text@1",
  ]);

  // A task retyped while unused, then annotated before publishing: its annotation is archived.
  await startEditing(page);
  await goToStep(page, "tasks", "Annotation tasks");
  await pickType(page, "Size", "Number");
  await project.annotate(
    "size@3",
    "ygg.value.text@1",
    { kind: "patient", id: rows.patient },
    { body: { text: "small" } },
  );
  await goToStep(page, "review", "Review and publish");
  await page.locator('[data-guide="manifest-publish"]').click();
  await page.locator('[data-guide="manifest-publish-confirm"]').click();
  await expect(dialog.locator('[data-guide="migration-groups"]')).toContainText(
    "Type, level, modality or region changed: 1 annotation is archived",
  );
  await dialog.locator('[data-guide="migration-publish"]').click();
  await expect(page.locator('[data-guide="manifest-published"]')).toContainText(
    "Version 4 is live and published.",
  );
});
