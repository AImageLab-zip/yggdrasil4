/**
 * Interactive processors: smart segment with the SDK's region-grow test processor
 * (`sdk/python-processor/examples/region-grow`, `ygg-processor serve`) against the suite's API.
 *
 * Opening the series in annotation mode opens a session (the processor loads the series). S arms
 * the tool on the labelmap task; a drag around the orientation phantom's right marker on the axial
 * slice through its centre, and clicks there (a right click outside it), get a mask of that slice
 * back (sealed both ways under the session key; the server relays ciphertext), shown as a preview
 * that Escape discards and Enter accepts into the label: one undoable change, autosaved. On a
 * polygon task the accepted outline is a polygon of the reader's. Leaving annotation mode ends the
 * session, which completes the job.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { API_PORT } from "./env.ts";
import { type E2eDescriptor, FreshProject } from "./fresh.ts";
import { expectSynced, signInWithOtp, unlockWithDeviceKey } from "./helpers.ts";
import { axialThroughCentre, maskAt, openSeries, type Point3, uploadPhantom } from "./phantom.ts";
import { enableViewerHooks, LOCAL_SERVICES_ARGS, volumeHook } from "./viewer.ts";

const root = new URL("../../..", import.meta.url).pathname;
const EXAMPLE = `${root}sdk/python-processor/examples/region-grow`;
const DESCRIPTOR_FILE = `${EXAMPLE}/descriptor.json`;
const REGION = { id: "region", name: "Region", color: "#3E63DD" };

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "ct",
      plugin: "ygg.volume@1",
      name: "CT",
      formats: ["dicom"],
      deid: { profile: "ps3.15-basic", options: ["clean-descriptors"] },
      layout: "mpr",
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [
    {
      id: "organ",
      name: "Organ",
      type: "ygg.segmentation.labelmap@1",
      level: "series",
      modality: "ct",
      config: { labels: [REGION] },
    },
    {
      id: "outline",
      name: "Outline",
      type: "ygg.geometry.polygon@1",
      level: "series",
      modality: "ct",
      config: { labels: [REGION] },
    },
  ],
  processors: [
    {
      id: "grow",
      trigger: "interactive",
      access: "per-job",
      outputs: [
        { output: "mask", task: "organ" },
        { output: "outline", task: "outline" },
      ],
    },
  ],
});

/** The right marker's centre on the axial slice z = 0 (`phantom.ts`). */
const RIGHT: Point3 = [-35, 0, 0];

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });

test("smart segment: a preview from a box or clicks, Escape discards, Enter accepts", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    const signedOut = message.text().includes("status of 401 (Unauthorized)");
    if (message.type() === "error" && !signedOut) errors.push(message.text());
  });
  await page.addInitScript(enableViewerHooks);

  const { project } = await FreshProject.createActive("assist", MANIFEST, ["Modena"]);
  const bytes = readFileSync(DESCRIPTOR_FILE);
  await project.registerProcessor(
    "grow",
    JSON.parse(bytes.toString("utf8")) as E2eDescriptor,
    undefined,
    bytes,
  );
  const keys = testInfo.outputPath("processor-keys.json");
  const settings = project.processorSettings(keys);
  const work = testInfo.outputPath("work");
  mkdirSync(work, { recursive: true });
  const { api } = project.admin.session;
  const jobs = async () =>
    (
      await api.GET("/v1/projects/{project_id}/jobs", {
        params: { path: { project_id: project.id } },
      })
    ).data?.items ?? [];
  const saved = async (seriesId: string, task: string) =>
    (await project.annotations(seriesId)).filter(({ row }) => row.task.startsWith(`${task}@`));

  let processor: ChildProcess | undefined;
  let log = "";
  try {
    processor = spawn(
      "uv",
      ["run", "ygg-processor", "serve", "region_grow:handle", "--wait", "5"],
      {
        cwd: EXAMPLE,
        env: {
          ...process.env,
          YGG_PROCESSOR_URL: `http://127.0.0.1:${API_PORT}`,
          YGG_PROCESSOR_ID: settings.id,
          YGG_PROCESSOR_TOKEN: settings.token,
          YGG_PROCESSOR_KEYS: keys,
          YGG_PROCESSOR_DESCRIPTOR: DESCRIPTOR_FILE,
          YGG_PROCESSOR_ROOT: settings.root,
          YGG_PROCESSOR_STATE: testInfo.outputPath("processor-state.json"),
          YGG_PROCESSOR_WORK_DIR: work,
        },
      },
    );
    processor.stdout?.on("data", (data: Buffer) => {
      log += data.toString();
    });
    processor.stderr?.on("data", (data: Buffer) => {
      log += data.toString();
    });

    await signInWithOtp(page, project.admin.email);
    await unlockWithDeviceKey(page, project.admin.device);
    await uploadPhantom(page, project, testInfo, "AI-001");
    await page.goto("/");
    await unlockWithDeviceKey(page, project.admin.device);
    const seriesId = await openSeries(page, project, true);
    await axialThroughCentre(page, seriesId);
    const organ = page.locator('[data-guide="task-organ"]');
    const panel = organ.locator('[data-guide="smart-segment-panel"]');
    const status = panel.locator('[data-guide="smart-segment-status"]');
    const result = panel.locator('[data-guide="smart-segment-result"]');

    await test.step("the item opens a session; S arms the tool on the labelmap task", async () => {
      // Before the tool is armed, the processor already has the session.
      await expect
        .poll(async () => (await jobs()).map((job) => job.session), { timeout: 30_000 })
        .toEqual([true]);
      await expect(page.locator('[data-guide="palette-smart-segment"]')).toBeVisible();
      await page.keyboard.press("s");
      await expect(organ.locator('[data-guide="labelmap-mode-smart"]')).toHaveAttribute(
        "data-selected",
        "true",
      );
      await expect(status).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
      await expect(status).toHaveText(
        "Click inside the object on a slice, right-click outside it, or drag a box around it.",
      );
      await expectNoViolations(page);
    });

    await test.step("a box around the marker: a preview, which Escape discards", async () => {
      const hook = volumeHook(page, seriesId);
      const [x0, y0] = await hook.clientPoint("axial", [RIGHT[0] - 6, RIGHT[1] - 6, 0]);
      const [x1, y1] = await hook.clientPoint("axial", [RIGHT[0] + 6, RIGHT[1] + 6, 0]);
      await page.mouse.move(x0, y0);
      await page.mouse.down();
      await page.mouse.move(x1, y1, { steps: 5 });
      await page.mouse.up();
      await expect(page.locator('[data-guide="assist-box"]').first()).toBeVisible();
      await expect(result).toHaveAttribute("data-result", "preview", { timeout: 30_000 });
      await expect(panel.locator('[data-guide="smart-segment-latency"]')).toHaveText(
        /^Last result in [\d,]+ ms$/,
      );
      await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBeGreaterThan(50);
      // Shown, not kept.
      expect(await saved(seriesId, "organ")).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(result).toHaveCount(0);
      await expect(page.locator('[data-guide="assist-box"]')).toHaveCount(0);
      await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBe(0);
      // The tool stays armed.
      await expect(status).toHaveAttribute("data-status", "ready");
    });

    await test.step("clicks refine the preview; Enter accepts it as one change", async () => {
      const [x, y] = await volumeHook(page, seriesId).clientPoint("axial", RIGHT);
      await page.mouse.click(x, y);
      await expect(result).toHaveAttribute("data-result", "preview", { timeout: 30_000 });
      // A right click is a point outside the object.
      const [bx, by] = await volumeHook(page, seriesId).clientPoint("axial", [0, -40, 0]);
      await page.mouse.click(bx, by, { button: "right" });
      await expect(page.locator('[data-guide="assist-point"]')).toHaveCount(2);
      await expect(page.locator('[data-guide="assist-point"][data-positive="false"]')).toHaveCount(
        1,
      );
      await expect(status).toHaveText(/drag a box/, { timeout: 30_000 });
      await expect(result).toHaveAttribute("data-result", "preview");
      await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBeGreaterThan(50);
      await page.keyboard.press("Enter");
      await expect(result).toHaveCount(0);
      await expect(page.locator('[data-guide="assist-point"]')).toHaveCount(0);
      await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBeGreaterThan(50);
      await expectSynced(page);
      const [mask] = await saved(seriesId, "organ");
      expect(mask?.row.provenance.actor.kind).toBe("user");
      // One undo takes it away, redo puts it back.
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBe(0);
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBeGreaterThan(50);
      await expectSynced(page);
      await expectNoViolations(page);
    });

    await test.step("on a polygon task, the accepted outline is a polygon of the reader's", async () => {
      const outline = page.locator('[data-guide="task-outline"]');
      await outline.locator('[data-guide="smart-segment-toggle"]').click();
      await expect(organ.locator('[data-guide="smart-segment-panel"]')).toHaveCount(0);
      const outlinePanel = outline.locator('[data-guide="smart-segment-panel"]');
      await expect(outlinePanel.locator('[data-guide="smart-segment-status"]')).toHaveAttribute(
        "data-status",
        "ready",
      );
      const [x, y] = await volumeHook(page, seriesId).clientPoint("axial", RIGHT);
      await page.mouse.click(x, y);
      const accept = outlinePanel.locator('[data-guide="smart-segment-accept"]');
      await expect(accept).toBeVisible({ timeout: 30_000 });
      await accept.click();
      await expectSynced(page);
      await expect
        .poll(async () => (await saved(seriesId, "outline")).length, { timeout: 20_000 })
        .toBe(1);
      const [polygon] = await saved(seriesId, "outline");
      const payload = polygon?.payload as
        | { selector?: { geometry?: { type?: string } } }
        | undefined;
      expect(payload?.selector?.geometry?.type).toBe("Polygon");
    });

    await test.step("leaving annotation mode ends the session, which completes its job", async () => {
      await page.locator('[data-guide="exit-annotate"]').click();
      await expect(page.locator('[data-guide="smart-segment-panel"]')).toHaveCount(0);
      await expect
        .poll(async () => (await jobs()).map((job) => `${job.session}:${job.status}`), {
          timeout: 30_000,
        })
        .toEqual(["true:succeeded"]);
    });
  } finally {
    processor?.kill("SIGINT");
    await testInfo.attach("processor.log", { body: log, contentType: "text/plain" });
  }
  expect(errors).toEqual([]);
});
