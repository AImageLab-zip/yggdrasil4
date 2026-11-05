/**
 * The dental catalog plugin (`plugins/dental`), the worked example of the plugin API: built as
 * its README says, added in the console's Plugins section with its two annotation types and its
 * modality, enabled, loaded by the app under its CSP with its integrity checked, and used in a
 * project: a reader charts teeth with the odontogram's control, which autosaves and submits like
 * any answer, and the chart is there again after a reload.
 */
import { execFileSync } from "node:child_process";
import { expect, type Page, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import {
  annotating,
  expectSynced,
  operatorSql,
  signInAsSuperadmin,
  signInWithOtp,
  submitByLeaving,
  unlockHere,
  unlockWithDeviceKey,
} from "./helpers.ts";

const ROOT = new URL("../../../", import.meta.url).pathname;
const DIST = new URL("plugins/dental/dist/", `file://${ROOT}`).pathname;
const PLUGIN = "it.unimore.aimagelab.dental";

const STATUSES = [
  ["present", "Present"],
  ["missing", "Missing"],
  ["implant", "Implant"],
  ["crown", "Crown"],
  ["root-remnant", "Root remnant"],
  ["impacted", "Impacted"],
  ["deciduous", "Retained deciduous"],
].map(([id, name]) => ({ id, name }));

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [{ id: "xr", plugin: "ygg.image2d@1", name: "Radiographs" }],
  tasks: [
    {
      id: "chart",
      name: "Dental chart",
      type: `${PLUGIN}.odontogram@1`,
      level: "patient",
      required: true,
      config: { dentition: "permanent", statuses: STATUSES },
    },
  ],
});

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  // The package's two files, as its README builds them.
  execFileSync("pnpm", ["--filter", "@yggdrasil/plugin-dental", "build"], {
    cwd: ROOT,
    stdio: "ignore",
  });
  // A retry starts from an empty catalog (one entry per plugin version).
  operatorSql("DELETE FROM plugin_catalog WHERE plugin_id = %s", [PLUGIN]);
});

// Other specs' pages would load it too: the catalog is the installation's.
test.afterAll(() => operatorSql("DELETE FROM plugin_catalog WHERE plugin_id = %s", [PLUGIN]));

let consolePage: Page;

test("a superadmin adds and enables the dental plugin; the app loads it", async ({ browser }) => {
  consolePage = await (await browser.newContext()).newPage();
  await signInAsSuperadmin(consolePage);
  await consolePage.locator('[data-guide="console-nav-plugins"]').click();
  await expect(consolePage.getByRole("heading", { name: "Plugins" })).toBeVisible();

  const chooser = consolePage.waitForEvent("filechooser");
  await consolePage.locator('[data-guide="console-plugins-add"]').click();
  await (await chooser).setFiles([`${DIST}yggdrasil-plugin.json`, `${DIST}plugin.js`]);
  const dialog = consolePage.locator('[data-guide="plugin-add-dialog"]');
  await expect(dialog.locator('[data-guide="plugin-details"]')).toContainText(`${PLUGIN} 1.0.0`);
  const types = dialog.locator('[data-guide="plugin-types"]');
  await expect(types).toContainText(`${PLUGIN}.odontogram@1`);
  await expect(types).toContainText(`${PLUGIN}.tooth-marker@1`);
  await expect(dialog).toContainText(`${PLUGIN}.photo-set@1`);
  await expectNoViolations(consolePage);
  await dialog.locator('[data-guide="plugin-add-submit"]').click();
  await expect(dialog).toHaveCount(0);

  const entry = consolePage.locator('[data-guide="console-plugin-entry"]', {
    hasText: "Dental charting",
  });
  await expect(entry).toHaveAttribute("data-state", "disabled");
  await entry.locator('[data-guide="plugin-enable"]').click();
  await consolePage.locator('[data-guide="plugin-enable-confirm"]').click();
  await expect(entry).toHaveAttribute("data-state", "enabled");
  await entry.locator('[data-guide="plugin-reload"]').click();
  // Loaded: the module passed its integrity, registered exactly its manifest's three plugins, and
  // the photo set's descriptor passed the contract's checks.
  await expect(entry.locator('[data-guide="plugin-load"]')).toHaveAttribute(
    "data-state",
    "loaded",
    { timeout: 30_000 },
  );
  await consolePage.context().close();
});

test("a reader charts teeth with the odontogram; the chart autosaves, submits and persists", async ({
  page,
}) => {
  const { project, sites } = await FreshProject.createActive("dental", MANIFEST, ["Modena"]);
  const { patient } = await project.createSeries(
    sites.get("Modena") ?? "",
    "DENT-001",
    "xr",
    "ygg.image2d@1",
  );
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  const workspace = annotating(`/projects/${project.id}/workspace?item=${patient}`);
  await page.goto(workspace);
  await unlockHere(page);

  const task = page.locator('[data-guide="task-chart"]');
  const chart = task.locator('[data-guide="dental-odontogram"]');
  // Tooth 36 (lower left first molar): an implant.
  await chart.getByRole("radio", { name: "Tooth 36" }).click({ timeout: 30_000 });
  const statuses = chart.locator('[data-guide="dental-odontogram-status"]');
  await expect(statuses).toContainText("Status of tooth 36");
  await statuses.getByText("Implant", { exact: true }).click();
  await expect(chart.getByRole("radio", { name: "Tooth 36: Implant" })).toBeVisible();
  // Tooth 18 by keyboard: on the tooth, the digit 2 is the second status, missing.
  await chart.getByRole("radio", { name: "Tooth 18" }).click();
  await page.keyboard.press("2");
  await expect(chart.getByRole("radio", { name: "Tooth 18: Missing" })).toBeVisible();
  // The rest present, in one go.
  await chart.getByRole("button", { name: "Mark the uncharted teeth: Present" }).click();
  await expectNoViolations(page);

  await expectSynced(page);
  await expect
    .poll(async () =>
      (await project.annotationsOf({ patientId: patient })).map((a) => a.row.status),
    )
    .toEqual(["draft"]);
  await submitByLeaving(page, { stay: true });
  await expect
    .poll(
      async () => (await project.annotationsOf({ patientId: patient })).map((a) => a.row.status),
      { timeout: 20_000 },
    )
    .toEqual(["submitted"]);
  const [answer] = await project.annotationsOf({ patientId: patient });
  expect(answer?.row.task).toBe("chart@1");
  const body = answer?.payload.body as { teeth: Record<string, string> } | undefined;
  const teeth = body?.teeth ?? {};
  expect(Object.keys(teeth)).toHaveLength(32);
  expect(teeth["36"]).toBe("implant");
  expect(teeth["18"]).toBe("missing");
  expect(teeth["11"]).toBe("present");

  // After a reload, the chart is read back from the server, decrypted in this browser.
  await page.goto(workspace);
  await unlockHere(page);
  const shown = page.locator('[data-guide="task-chart"]');
  await expect(
    shown
      .getByRole("radio", { name: "Tooth 36: Implant" })
      .or(shown.getByText("Implant: 36", { exact: true })),
  ).toBeVisible({ timeout: 30_000 });
});
