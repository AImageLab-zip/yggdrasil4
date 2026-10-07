/**
 * Typed answers survive the keys locking and the session ending (WP-51, CLAUDE.md's autosave
 * invariant): each scenario types an answer and at once (d) locks, (e) signs out, (f) has its
 * session revoked, or (g) is locked from a second tab. After signing in and unlocking again the
 * answer is in its field, and it reaches the server (read back through the API).
 */
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { FreshProject } from "./fresh.ts";
import { accountMenu, signInWithOtp, unlockWithRecoveryCode } from "./helpers.ts";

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
      id: "note",
      name: "Note",
      type: "ygg.value.text@1",
      level: "patient",
      config: { maxLength: 200 },
    },
  ],
});

test.describe.configure({ mode: "serial" });

let project: FreshProject;
let patientId = "";

test.beforeAll(async () => {
  const created = await FreshProject.createActive("autosave-answer", MANIFEST, ["Modena"]);
  project = created.project;
  const site = created.sites.get("Modena") ?? "";
  ({ patient: patientId } = await project.createSeries(site, "NOTE-001", "ct", "ygg.volume@1"));
});

async function watch(context: BrowserContext): Promise<string[]> {
  const errors: string[] = [];
  context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
  return errors;
}

const field = (page: Page) =>
  page.locator('[data-guide="task-note"]').getByRole("textbox", { name: "Note" });

/** Signs in, unlocks and opens the patient in the workspace. */
async function enter(page: Page): Promise<void> {
  await signInWithOtp(page, project.admin.email);
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  await page.goto(`/projects/${project.id}/workspace?item=${patientId}`);
  await unlockInPlace(page);
}

async function unlockInPlace(page: Page): Promise<void> {
  await page.getByRole("textbox", { name: "Recovery code" }).fill(project.admin.recoveryCode);
  await page.getByRole("button", { name: "Unlock with recovery code" }).click();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(field(page)).toBeVisible({ timeout: 30_000 });
}

/** The answer is back in its field, then on the server. */
async function answerIsBack(page: Page, text: string): Promise<void> {
  await expect(field(page)).toHaveValue(text);
  await expect(page.locator('[data-guide="save-state"]')).toHaveText("All changes saved.", {
    timeout: 30_000,
  });
  await expect
    .poll(async () => {
      const notes = await project.annotationsOf({ task: "note" });
      return notes.map(({ payload }) => (payload.body as { text?: string }).text);
    })
    .toEqual([text]);
}

test("(d) Lock keeps a typed answer", async ({ context, page }) => {
  const errors = await watch(context);
  await enter(page);
  await field(page).fill("kept across a Lock");
  await accountMenu(page, project.admin.email, "Lock");
  await unlockInPlace(page);
  await answerIsBack(page, "kept across a Lock");
  expect(errors).toEqual([]);
});

test("(e) signing out keeps a typed answer", async ({ context, page }) => {
  const errors = await watch(context);
  await enter(page);
  await field(page).fill("kept across a sign-out");
  await accountMenu(page, project.admin.email, "Sign out");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await enter(page);
  await answerIsBack(page, "kept across a sign-out");
  expect(errors).toEqual([]);
});

test("(f) an expired session keeps a typed answer", async ({ context, page }) => {
  const errors = await watch(context);
  await enter(page);
  // The page's session ends; the answer's server save then meets a 401.
  const signedOut = await project.admin.session.api.POST("/v1/me/sessions/sign-out-others");
  expect(signedOut.response.status).toBe(204);
  await field(page).fill("kept across an expired session");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible({ timeout: 30_000 });
  await enter(page);
  await answerIsBack(page, "kept across an expired session");
  expect(errors).toEqual([]);
});

test("(g) a Lock in a second tab keeps a typed answer", async ({ context, page }) => {
  const errors = await watch(context);
  await enter(page);
  const second = await context.newPage();
  await second.goto("/");
  await unlockWithRecoveryCode(second, project.admin.recoveryCode);
  await field(page).fill("kept across a Lock elsewhere");
  await accountMenu(second, project.admin.email, "Lock");
  await expect(page.getByRole("textbox", { name: "Recovery code" })).toBeVisible();
  await second.close();
  await unlockInPlace(page);
  await answerIsBack(page, "kept across a Lock elsewhere");
  expect(errors).toEqual([]);
});
