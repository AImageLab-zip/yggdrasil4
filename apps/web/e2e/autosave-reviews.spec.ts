/**
 * A review reason survives the autosave matrix (WP-52; scenarios in `autosave.ts`). Each scenario
 * rejects a submitted answer in review mode, types a reason and cancels the dialog, then is cut
 * short; back in review mode, Reject opens with the reason typed, and the verdict reaches the
 * server with it. With an expired session (f) the verdict is confirmed and meets a 401: it is
 * queued with its reason and sent once the reviewer is back, without asking again.
 */
import { expect, type Page, test } from "@playwright/test";
import { enter, interrupt, type Place, SCENARIOS, type Scenario, watchErrors } from "./autosave.ts";
import { FreshProject } from "./fresh.ts";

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

// Each test stands alone (its own patient, place or values), so one failing does not skip the rest.
test.describe.configure({ mode: "default" });

let project: FreshProject;
let site = "";

test.beforeAll(async () => {
  const created = await FreshProject.createActive("autosave-review", MANIFEST, ["Modena"]);
  project = created.project;
  site = created.sites.get("Modena") ?? "";
});

/** A patient with a submitted note to review; returns the patient's and the note's IDs. */
async function reviewable(pseudonym: string) {
  const { patient } = await project.createSeries(site, pseudonym, "ct", "ygg.volume@1");
  const note = await project.annotate(
    "note@1",
    "ygg.value.text@1",
    { kind: "patient", id: patient },
    { body: { text: `to review ${pseudonym}` } },
  );
  return { patient, note };
}

const place = (patient: string): Place => ({
  account: project.admin,
  path: `/projects/${project.id}/workspace?item=${patient}`,
  ready: async (page) => {
    // The item is open: its tasks show (annotate mode) or its answers (review mode).
    await expect(
      page.locator('[data-guide="task-note"], [data-guide="review-item"]').first(),
    ).toBeVisible({ timeout: 30_000 });
  },
});

async function reviewMode(page: Page): Promise<void> {
  await page.locator('[data-guide="task-mode"]').getByText("Review", { exact: true }).click();
  await expect(page.locator('[data-guide="review-item"]')).toBeVisible();
}

const dialog = (page: Page) => page.locator('[data-guide="verdict-dialog"]');
const reasonField = (page: Page) =>
  dialog(page).getByRole("textbox", { name: "Reason (optional)" });

async function typeReason(page: Page, reason: string): Promise<void> {
  await reviewMode(page);
  await page.locator('[data-guide="review-reject"]').click();
  await reasonField(page).fill(reason);
}

/** The rejection and its reason are on the server. */
async function rejected(note: string, reason: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const [row] = (await project.annotationsOf({ task: "note" }))
          .map(({ row }) => row)
          .filter(({ id }) => id === note);
        if (!row?.review?.reason) return row?.status;
        return `${row.status}: ${await project.openText(row.review.reason, "audit-reason")}`;
      },
      { timeout: 30_000 },
    )
    .toBe(`rejected: ${reason}`);
}

for (const [n, [scenario, name]] of Object.entries(SCENARIOS).entries()) {
  test(`(${scenario}) ${name} keeps a review reason`, async ({ context, page }) => {
    test.setTimeout(120_000);
    const errors = watchErrors(context);
    const { patient, note } = await reviewable(`REVIEW-${n}`);
    const reason = `reason kept across ${name}`;
    const confirmed = scenario === "f";
    const back = await interrupt(
      scenario as Scenario,
      context,
      page,
      place(patient),
      async (page) => {
        await typeReason(page, reason);
        if (!confirmed) {
          await dialog(page).getByRole("button", { name: "Cancel" }).click();
          await expect(dialog(page)).toBeHidden();
        }
      },
      // The verdict is sent; its request meets the ended session.
      async (page) => dialog(page).getByRole("button", { name: "Reject" }).click(),
    );
    await reviewMode(back);
    if (!confirmed) {
      await back.locator('[data-guide="review-reject"]').click();
      await expect(reasonField(back)).toHaveValue(reason);
      await dialog(back).getByRole("button", { name: "Reject" }).click();
      await expect(dialog(back)).toBeHidden();
    }
    await expect(
      back.locator('[data-guide="review-item"] [data-guide="annotation-status"]'),
    ).toHaveText("Rejected", { timeout: 30_000 });
    await rejected(note, reason);
    expect(errors).toEqual([]);
  });
}

test("a verdict sent offline is queued and sent once the connection is back", async ({
  context,
  page,
}) => {
  test.setTimeout(120_000);
  const errors = watchErrors(context);
  const { patient, note } = await reviewable("REVIEW-OFFLINE");
  await enter(page, place(patient));
  await typeReason(page, "sent when back online");
  await context.setOffline(true);
  await dialog(page).getByRole("button", { name: "Reject" }).click();
  // The dialog closes; the item says the verdict waits to be sent.
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator('[data-guide="review-queued"]')).toBeVisible();
  await context.setOffline(false);
  await expect(
    page.locator('[data-guide="review-item"] [data-guide="annotation-status"]'),
  ).toHaveText("Rejected", { timeout: 60_000 });
  await rejected(note, "sent when back online");
  expect(errors).toEqual([]);
});
