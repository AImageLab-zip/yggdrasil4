/**
 * The plugin catalog: the template plugin (`examples/plugin-template`), built as the
 * guide "Writing a task plugin" says, is added in the console's Plugins section, enabled, loaded
 * by the app under its CSP with its integrity checked, and used in a project: a reader answers its
 * task with the plugin's control, which autosaves and submits like any answer. Its message
 * catalogs are added with it. A module or a catalog whose bytes differ
 * from the catalog's integrity is not loaded.
 */
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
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
const DIST = new URL("examples/plugin-template/dist/", `file://${ROOT}`).pathname;
const PLUGIN = "org.example.rating";

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [{ id: "xr", plugin: "ygg.image2d@1", name: "Radiographs" }],
  tasks: [
    {
      id: "quality",
      name: "Image quality",
      type: "org.example.rating@1",
      level: "patient",
      required: true,
      config: { max: 5 },
    },
  ],
});

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  // The template's files, as its README builds them.
  execFileSync("pnpm", ["--filter", "@yggdrasil/plugin-template", "build"], {
    cwd: ROOT,
    stdio: "ignore",
  });
  // A retry starts from an empty catalog (one entry per plugin version).
  operatorSql("DELETE FROM plugin_catalog WHERE plugin_id = %s", [PLUGIN]);
});

// Other specs' pages would load it too: the catalog is the installation's.
test.afterAll(() => operatorSql("DELETE FROM plugin_catalog WHERE plugin_id = %s", [PLUGIN]));

let consolePage: Page;

test("a superadmin adds and enables the template plugin; the app loads it", async ({ browser }) => {
  consolePage = await (await browser.newContext()).newPage();
  await signInAsSuperadmin(consolePage);
  await consolePage.locator('[data-guide="console-nav-plugins"]').click();
  await expect(consolePage.getByRole("heading", { name: "Plugins" })).toBeVisible();
  await expect(consolePage.locator('[data-guide="console-plugins-empty"]')).toBeVisible();

  // Every file of the package; the module alone is refused before anything is sent, and so is a
  // package without a file its manifest lists.
  let chooser = consolePage.waitForEvent("filechooser");
  await consolePage.locator('[data-guide="console-plugins-add"]').click();
  await (await chooser).setFiles([`${DIST}plugin.js`]);
  await expect(consolePage.locator('[data-guide="console-plugins-problem"]')).toContainText(
    "Select the manifest",
  );
  chooser = consolePage.waitForEvent("filechooser");
  await consolePage.locator('[data-guide="console-plugins-add"]').click();
  await (await chooser).setFiles([`${DIST}yggdrasil-plugin.json`, `${DIST}plugin.js`]);
  await expect(consolePage.locator('[data-guide="console-plugins-problem"]')).toContainText(
    "Missing messages.en.json: select it too.",
  );
  chooser = consolePage.waitForEvent("filechooser");
  await consolePage.locator('[data-guide="console-plugins-add"]').click();
  await (await chooser).setFiles(readdirSync(DIST).map((name) => `${DIST}${name}`));
  const dialog = consolePage.locator('[data-guide="plugin-add-dialog"]');
  await expect(dialog.locator('[data-guide="plugin-details"]')).toContainText(
    "org.example.rating 1.1.0",
  );
  await expect(dialog.locator('[data-guide="plugin-files"]')).toContainText("messages.it.json");
  await expect(dialog.locator('[data-guide="plugin-types"]')).toHaveText("org.example.rating@1");
  await expectNoViolations(consolePage);
  await dialog.locator('[data-guide="plugin-add-submit"]').click();
  await expect(dialog).toHaveCount(0);

  const entry = consolePage.locator('[data-guide="console-plugin-entry"]', {
    hasText: "Star rating",
  });
  await expect(entry).toHaveAttribute("data-state", "disabled");
  await entry.locator('[data-guide="plugin-enable"]').click();
  // Enabling names exactly what is trusted, in an alert dialog.
  const enable = consolePage.getByRole("alertdialog", { name: /^Enable .+\?$/ });
  await expect(enable.locator('[data-guide="plugin-integrity"]')).toContainText("sha384-");
  await consolePage.locator('[data-guide="plugin-enable-confirm"]').click();
  await expect(entry).toHaveAttribute("data-state", "enabled");
  // Enabled after this page started: it loads from the next start.
  await expect(entry.locator('[data-guide="plugin-load"]')).toHaveAttribute(
    "data-state",
    "pending",
  );
  await entry.locator('[data-guide="plugin-reload"]').click();
  await expect(entry.locator('[data-guide="plugin-load"]')).toHaveAttribute(
    "data-state",
    "loaded",
    { timeout: 30_000 },
  );
  await expectNoViolations(consolePage);
});

test("a project's task uses the plugin's type; the answer autosaves and submits", async ({
  page,
}) => {
  const { project, sites } = await FreshProject.createActive("plugin", MANIFEST, ["Modena"]);
  const { patient } = await project.createSeries(
    sites.get("Modena") ?? "",
    "PLUG-001",
    "xr",
    "ygg.image2d@1",
  );
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(annotating(`/projects/${project.id}/workspace?item=${patient}`));
  await unlockHere(page);

  const task = page.locator('[data-guide="task-quality"]');
  await task.getByText("★★★★", { exact: true }).click({ timeout: 30_000 });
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
      {
        timeout: 20_000,
      },
    )
    .toEqual(["submitted"]);
  const [answer] = await project.annotationsOf({ patientId: patient });
  expect(answer?.row.task).toBe("quality@1");
  expect(answer?.payload.body).toEqual({ stars: 4 });
});

test("a message catalog that fails its integrity keeps the plugin out", async () => {
  await consolePage.route("**/v1/plugins/*/files/messages.it.json", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ "org.example.rating.name": "Altro" }),
    }),
  );
  await consolePage.reload();
  const entry = consolePage.locator('[data-guide="console-plugin-entry"]', {
    hasText: "Star rating",
  });
  await expect(entry.locator('[data-guide="plugin-load"]')).toHaveAttribute(
    "data-state",
    "failed-integrity",
    { timeout: 30_000 },
  );
  await consolePage.unroute("**/v1/plugins/*/files/messages.it.json");
});

test("a module that fails its integrity is not loaded", async () => {
  // The server (or anything between) hands out other bytes than the catalog pinned.
  await consolePage.route("**/v1/plugins/*/module.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: "export default () => ({ annotationTypes: [] });\n",
    }),
  );
  await consolePage.reload();
  const entry = consolePage.locator('[data-guide="console-plugin-entry"]', {
    hasText: "Star rating",
  });
  await expect(entry.locator('[data-guide="plugin-load"]')).toHaveAttribute(
    "data-state",
    "failed-integrity",
    { timeout: 30_000 },
  );
  await consolePage.unroute("**/v1/plugins/*/module.js");
  await consolePage.context().close();
});
