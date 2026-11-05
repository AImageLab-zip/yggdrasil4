/**
 * The setup wizard's text autosaves (scenarios in `autosave.ts`): there is no Save button.
 * Each scenario types the public summary and the encrypted protocol and is cut short; back in the
 * Basics step, both are in their fields and reach the server (the protocol as `project-text`
 * under the project key).
 */
import { expect, type Page, test } from "@playwright/test";
import { enter, interrupt, type Place, SCENARIOS, type Scenario, watchErrors } from "./autosave.ts";
import { FreshProject } from "./fresh.ts";

// Each test stands alone (its own patient, place or values), so one failing does not skip the rest.
test.describe.configure({ mode: "default" });

let project: FreshProject;

test.beforeAll(async () => {
  project = await FreshProject.create("autosave-wizard");
});

const summaryField = (page: Page) => page.getByRole("textbox", { name: "Public summary" });
const protocolField = (page: Page) =>
  page.locator('[data-guide="wizard-protocol"]').getByRole("textbox", { name: "Protocol" });

const place = (): Place => ({
  account: project.admin,
  path: `/projects/${project.id}/setup?step=basics`,
  ready: async (page) => {
    await expect(protocolField(page)).toBeVisible({ timeout: 30_000 });
  },
});

test("typing inside a manifest field keeps the caret where it is", async ({ page }) => {
  await enter(page, place());
  await page.goto(`/projects/${project.id}/setup?step=structure`);
  // A timepoint's name lives in the manifest draft, whose query tells the page of a change late.
  await page.getByRole("button", { name: "Add timepoint" }).click();
  const name = page.getByRole("textbox", { name: "Name" }).first();
  await name.fill("Baseline");
  await expect(name).toHaveValue("Baseline");
  // Into the middle, one key at a time: a caret moved to the end would put the second at the end.
  await name.press("Home");
  await name.press("ArrowRight");
  await name.press("ArrowRight");
  await name.pressSequentially("XY", { delay: 60 });
  await expect(name).toHaveValue("BaXYseline");
});

for (const [scenario, name] of Object.entries(SCENARIOS)) {
  test(`(${scenario}) ${name} keeps the summary and the protocol`, async ({ context, page }) => {
    test.setTimeout(120_000);
    const errors = watchErrors(context);
    const summary = `Summary kept across ${name}.`;
    const protocol = `Protocol kept across ${name}.`;
    const back = await interrupt(scenario as Scenario, context, page, place(), async (page) => {
      await summaryField(page).fill(summary);
      await protocolField(page).fill(protocol);
    });
    await expect(summaryField(back)).toHaveValue(summary);
    await expect(protocolField(back)).toHaveValue(protocol);
    for (const section of ["wizard-public", "wizard-private"]) {
      await expect(
        back.locator(`[data-guide="${section}"] [data-guide="autosave-state"]`),
      ).toHaveText("All changes saved.", { timeout: 30_000 });
    }
    await expect
      .poll(
        async () => {
          const stored = await project.read();
          return {
            summary: stored.summary,
            protocol: stored.protocol && (await project.openText(stored.protocol, "project-text")),
          };
        },
        { timeout: 30_000 },
      )
      .toEqual({ summary, protocol });
    expect(errors).toEqual([]);
  });
}
