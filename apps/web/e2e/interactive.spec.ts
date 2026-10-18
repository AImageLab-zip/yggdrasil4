/**
 * Interactive processors (WP-86): AI assist with the SDK's region-grow test processor
 * (`sdk/python-processor/examples/region-grow`, `ygg-processor serve`) against the suite's API.
 *
 * The reader opens a session from a labelmap task, clicks on the orientation phantom's right
 * marker on the axial slice through its centre and gets a mask of that slice back (sealed both
 * ways under the session key; the server relays ciphertext), applied at once (painted on their
 * mask, autosaved); a second click refines it in place, so one undo (the panel's, or mod+z)
 * discards it. On a polygon task the applied outline is a polygon of theirs.
 * Ending the session completes the job.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { API_PORT } from "./env.ts";
import { type E2eDescriptor, FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockWithDeviceKey } from "./helpers.ts";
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

test("AI assist: click, the mask is applied at once, refined in place, undone", async ({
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
    const seriesId = await openSeries(page, project);
    await axialThroughCentre(page, seriesId);
    const organ = page.locator('[data-guide="task-organ"]');
    const assist = organ.locator('[data-guide="assist"]');
    const status = assist.locator('[data-guide="assist-status"]');

    await test.step("open a session; the processor takes it and opens the series", async () => {
      await expect(assist).toContainText("keys of this series only");
      await assist.locator('[data-guide="assist-toggle"]').click();
      await expect(status).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
      await expect(status).toHaveText(
        "Click inside the object on a slice; Shift-click outside it.",
      );
      await expectNoViolations(page);
    });

    await test.step("click on the marker: the mask is applied at once and autosaved", async () => {
      const [x, y] = await volumeHook(page, seriesId).clientPoint("axial", RIGHT);
      await page.mouse.click(x, y);
      await expect(page.locator('[data-guide="assist-point"]').first()).toBeVisible();
      const result = assist.locator('[data-guide="assist-proposal"]');
      await expect(result).toHaveAttribute("data-result", "applied", { timeout: 30_000 });
      await expect(result).toContainText("Applied on slice");
      await expect(assist.locator('[data-guide="assist-latency"]')).toHaveText(
        /^Last result in [\d,]+ ms$/,
      );
      await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBeGreaterThan(50);
      await expect(organ.locator('[data-guide="labelmap-save-state"]')).toHaveText("Mask saved.", {
        timeout: 30_000,
      });
      await expect(page.locator('[data-guide="save-state"]')).toHaveText("All changes saved.", {
        timeout: 20_000,
      });
      const [saved] = (await project.annotations(seriesId)).filter(({ row }) =>
        row.task.startsWith("organ@"),
      );
      expect(saved?.row.provenance.actor.kind).toBe("user");
      await expectNoViolations(page);
    });

    await test.step("another click refines it in place: one undo discards it", async () => {
      const [x, y] = await volumeHook(page, seriesId).clientPoint("axial", RIGHT);
      await page.mouse.click(x + 2, y);
      await expect(page.locator('[data-guide="assist-point"]')).toHaveCount(2);
      await expect(assist.locator('[data-guide="assist-status"]')).toHaveText(
        "Click inside the object on a slice; Shift-click outside it.",
        { timeout: 30_000 },
      );
      const result = assist.locator('[data-guide="assist-proposal"]');
      await expect(result).toHaveAttribute("data-result", "applied");
      await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBeGreaterThan(50);
      // The refined result replaced the first one: a single undo clears the marker.
      await result.locator('[data-guide="assist-undo"]').click();
      await expect(result).toHaveCount(0);
      await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBe(0);
      // A new click applies again, and mod+z discards it as well.
      await page.mouse.click(x, y);
      await expect(result).toHaveAttribute("data-result", "applied", { timeout: 30_000 });
      await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBeGreaterThan(50);
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await maskAt(page, seriesId, RIGHT))[3]).toBe(0);
      await expect(result).toHaveCount(0);
      // Applied once more, it is what the reader keeps.
      await page.mouse.click(x, y);
      await expect(result).toHaveAttribute("data-result", "applied", { timeout: 30_000 });
      await expect(page.locator('[data-guide="save-state"]')).toHaveText("All changes saved.", {
        timeout: 20_000,
      });
    });

    await test.step("on a polygon task, the applied outline is a polygon of the reader's", async () => {
      const outline = page.locator('[data-guide="task-outline"]');
      const panel = outline.locator('[data-guide="assist"]');
      await panel.locator('[data-guide="assist-toggle"]').click();
      await expect(panel.locator('[data-guide="assist-status"]')).toHaveAttribute(
        "data-status",
        "ready",
        { timeout: 60_000 },
      );
      const [x, y] = await volumeHook(page, seriesId).clientPoint("axial", RIGHT);
      await page.mouse.click(x, y);
      await expect(panel.locator('[data-guide="assist-proposal"]')).toHaveAttribute(
        "data-result",
        "applied",
        { timeout: 30_000 },
      );
      await expect(page.locator('[data-guide="save-state"]')).toHaveText("All changes saved.", {
        timeout: 20_000,
      });
      await expect
        .poll(
          async () =>
            (await project.annotations(seriesId)).filter(({ row }) =>
              row.task.startsWith("outline@"),
            ).length,
          { timeout: 20_000 },
        )
        .toBe(1);
      const [polygon] = (await project.annotations(seriesId)).filter(({ row }) =>
        row.task.startsWith("outline@"),
      );
      const payload = polygon?.payload as
        | { selector?: { geometry?: { type?: string } } }
        | undefined;
      const selector = payload?.selector;
      expect(selector?.geometry?.type).toBe("Polygon");
      await panel.locator('[data-guide="assist-stop"]').click();
      await expect(panel.locator('[data-guide="assist-status"]')).toHaveCount(0);
    });

    await test.step("ended sessions complete their jobs", async () => {
      const { api } = project.admin.session;
      await expect
        .poll(
          async () =>
            (
              await api.GET("/v1/projects/{project_id}/jobs", {
                params: { path: { project_id: project.id } },
              })
            ).data?.items.map((job) => `${job.session}:${job.status}`) ?? [],
          { timeout: 30_000 },
        )
        .toEqual(["true:succeeded", "true:succeeded"]);
    });
  } finally {
    processor?.kill("SIGINT");
    await testInfo.attach("processor.log", { body: log, contentType: "text/plain" });
  }
  expect(errors).toEqual([]);
});
