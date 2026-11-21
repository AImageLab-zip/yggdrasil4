/**
 * Processors from the web app, with the SDK's threshold processor
 * (`sdk/python-processor/examples/threshold`) run against the suite's API:
 *
 * - an admin registers it from the descriptor file and the operator's public keys, and gets its
 *   token once;
 * - uploading a CT series fires the on-upload trigger: a job with exactly the series' keys
 *   granted, which the admin cancels from the jobs list;
 * - a manual run from the workspace with a parameter from the descriptor's form, after the
 *   dialog shows what the job receives (each input verified inside the series), which the
 *   processor runs; its signed log decrypts in the jobs list and its signed proposal, shown
 *   in the task panel for a member to correct, is the threshold's mask;
 * - the setup wizard's Processors step adds an entry, and a task for its output, from a
 *   descriptor, which the register dialog offers once published (kept on the device), and the
 *   proposal of the processor so registered carries the descriptor's name;
 * - a NIfTI series gets its geometry at upload, so the processor reads it on that
 *   geometry and its proposal lies on it;
 * - a superadmin offers the threshold descriptor in the installation's catalog with the keys of
 *   the processor the installation runs; a project admin adds it and publishes, which registers
 *   it, and `ygg-processor run --claim` collects the registration and runs its job;
 * - a superadmin offers the threshold descriptor in the installation's catalog; a project
 *   admin adds it from the catalog in the wizard, publishes, registers it with keys and runs a
 *   job (the console's entry has the badge "Offered by {institution}"; the project's lists, one
 *   line each, say it in their title); a withdrawn entry is no longer offered and
 *   the project keeps its processor.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { type Browser, expect, type Page, type TestInfo, test } from "@playwright/test";
import { sameGeometry } from "../../../packages/cornerstone/src/labelmapFile.ts";
import { readVolumeFile } from "../../../packages/cornerstone/src/volumeFile.ts";
import { newUid, orientationCt, orientationPhantom } from "../../../scripts/seed/synthetic.ts";
import { expectNoViolations } from "./axe.ts";
import { API_PORT, INSTITUTION, WEB_URL } from "./env.ts";
import { FreshProject } from "./fresh.ts";
import {
  showAnswers,
  signInAsSuperadmin,
  signInWithOtp,
  unlockHere,
  unlockWithDeviceKey,
} from "./helpers.ts";
import { LOCAL_SERVICES_ARGS } from "./viewer.ts";

const root = new URL("../../..", import.meta.url).pathname;
const EXAMPLE = `${root}sdk/python-processor/examples/threshold`;
const DESCRIPTOR = `${EXAMPLE}/descriptor.json`;
const LABELMAP = "ygg.segmentation.labelmap@1";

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
      id: "bone",
      name: "Bone",
      type: LABELMAP,
      level: "series",
      modality: "ct",
      config: { labels: [{ id: "foreground", name: "Bone", color: "#E5484D" }] },
    },
  ],
  processors: [
    {
      id: "threshold",
      trigger: "on-upload",
      access: "per-job",
      outputs: [{ output: "mask", task: "bone" }],
    },
  ],
});

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });

/** `ygg-processor run --once` of the threshold example against the suite's API. */
function runThreshold(
  testInfo: TestInfo,
  keysFile: string,
  { processorId, token, root }: { processorId: string; token: string; root: string },
  descriptor = DESCRIPTOR,
) {
  const work = testInfo.outputPath("work");
  mkdirSync(work, { recursive: true });
  return yggProcessor(["run", "threshold:process", "--once", "--wait", "5"], {
    YGG_PROCESSOR_URL: `http://127.0.0.1:${API_PORT}`,
    YGG_PROCESSOR_ID: processorId,
    YGG_PROCESSOR_TOKEN: token,
    YGG_PROCESSOR_KEYS: keysFile,
    YGG_PROCESSOR_DESCRIPTOR: descriptor,
    YGG_PROCESSOR_ROOT: root,
    YGG_PROCESSOR_STATE: testInfo.outputPath("processor-state.json"),
    YGG_PROCESSOR_WORK_DIR: work,
  });
}

/** `ygg-processor` from the threshold example's folder; returns what it prints and logs. */
function yggProcessor(args: string[], env: Record<string, string> = {}) {
  const run = spawnSync("uv", ["run", "ygg-processor", ...args], {
    cwd: EXAMPLE,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 180_000,
  });
  if (run.status !== 0) throw new Error(`ygg-processor ${args[0]} failed:\n${run.stderr}`);
  return { stdout: run.stdout.trim(), stderr: run.stderr };
}

/** Opens `path` in a new page load, which locks the keys: unlocks them again there. */
async function visit(page: Page, _project: FreshProject, path: string) {
  await page.goto(path);
  await unlockHere(page);
  // A workspace's tasks: the side bar's Answers outside annotation mode.
  if (path.includes("/workspace?")) await showAnswers(page);
}

async function uploadPhantom(page: Page, project: FreshProject, paths: string[]) {
  await visit(page, project, `/projects/${project.id}`);
  await page.locator('[data-guide="project-upload"]').click();
  // Before anything is uploaded, the page says which processors run on the new data.
  await expect(page.locator('[data-guide="upload-processors"]')).toContainText(
    "Threshold segmentation",
  );
  const chooser = page.waitForEvent("filechooser");
  await page.locator('[data-guide="upload-choose-files"]').click();
  await (await chooser).setFiles(paths);
  // "1 file" or "N files".
  await expect(page.locator('[data-guide="upload-scan"]')).toContainText(`${paths.length} file`);
  await page
    .locator('[data-guide="upload-patient"]')
    .getByRole("textbox", { name: "Pseudonym" })
    .fill("THR-001");
  const status = page.locator('[data-guide="upload-status"]');
  await page.locator('[data-guide="upload-review"]').click();
  await expect(status).toHaveAttribute("data-phase", "review");
  const reviewed = page.locator('[data-guide="upload-review-series"]');
  await expect(reviewed.and(page.locator('[data-state="running"]'))).toHaveCount(0, {
    timeout: 60_000,
  });
  const unconfirmed = page.locator('[data-guide="upload-review-series"][data-state="unconfirmed"]');
  while ((await unconfirmed.count()) > 0) {
    await unconfirmed.first().locator('[data-guide="upload-review-confirm"]').click();
  }
  await page.locator('[data-guide="upload-start"]').click();
  await expect(status).toHaveText("Upload complete.", { timeout: 90_000 });
}

/** The Processors page's Connections view: registrations, tokens and the catalog. */
async function openProcessors(page: Page, project: FreshProject) {
  await visit(page, project, `/projects/${project.id}/processors?view=connections`);
  await expect(page.locator('[data-guide="processors-panel"]')).toBeVisible();
}

/** The Processors page's Jobs view. */
async function openJobs(page: Page, project: FreshProject) {
  await visit(page, project, `/projects/${project.id}/processors?view=jobs`);
  await expect(page.locator('[data-guide="jobs-panel"]')).toBeVisible();
}

/**
 * Registers the threshold processor from the Processors page, as an admin does with the
 * descriptor file and the operator's public keys; returns what the processor is configured with.
 */
async function registerThreshold(page: Page, project: FreshProject, publicKeys: string) {
  await openProcessors(page, project);
  const entry = page.locator('[data-guide="processor-entry"]');
  await expect(entry).toContainText("Entry threshold");
  await expect(entry).toContainText("Not registered");
  await entry.locator('[data-guide="processor-entry-register"]').click();
  const dialog = page.locator('[data-guide="register-dialog"]');
  // Run by another institution: the dialog opens on a pairing code.
  await dialog.locator('[data-guide="pairing-mode"]').click();
  const chooser = page.waitForEvent("filechooser");
  await dialog.locator('[data-guide="register-descriptor-file"]').click();
  await (await chooser).setFiles(DESCRIPTOR);
  await expect(dialog.locator('[data-guide="register-described"]')).toContainText(
    "Threshold segmentation (ygg.threshold 1.0.0)",
  );
  await dialog.getByRole("textbox", { name: "Public keys" }).fill(publicKeys);
  await expectNoViolations(page);
  await dialog.locator('[data-guide="register-submit"]').click();
  const id = dialog.getByRole("textbox", { name: "Registration ID" });
  await expect(id).toBeVisible();
  const processorId = await id.inputValue();
  const token = await dialog.getByRole("textbox", { name: "Token" }).inputValue();
  expect(token).toMatch(/^yggp_/);
  // The processor's trust anchor: the hash of the project's genesis record.
  const root = await dialog.getByRole("textbox", { name: "Project root" }).inputValue();
  expect(root).toBe(await project.root());
  await dialog.locator('[data-guide="processor-token-done"]').click();
  const row = page.locator('[data-guide="processor-row"]');
  await expect(row).toContainText("Threshold segmentation 1.0.0");
  // The served descriptor checks against the signed record: no alert.
  await expect(row.locator('[data-guide="processor-name"]')).toBeVisible();
  await expect(row.locator('[data-guide="processor-descriptor-alert"]')).toHaveCount(0);
  await expect(row.locator('[data-guide="processor-status"]')).toHaveText("Active");
  await expect(row.locator('[data-guide="processor-trigger"]')).toHaveText("Runs on upload");
  await expect(row.locator('[data-guide="processor-access"]')).toHaveText("Per-job access");
  return { processorId, token, root };
}

/** Switches the manifest view to its exact JSON. */
async function showJson(page: Page): Promise<void> {
  await page
    .locator('[data-guide="manifest-format"]')
    .getByRole("radio", { name: "JSON", exact: true })
    .click();
}

test("processors: register, run on upload and by hand, see the proposal", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    const signedOut = message.text().includes("status of 401 (Unauthorized)");
    if (message.type() === "error" && !signedOut) errors.push(message.text());
  });

  const { project } = await FreshProject.createActive("processors", MANIFEST, ["Modena"]);
  const keysFile = testInfo.outputPath("processor-keys.json");
  yggProcessor(["keygen", "--keys", keysFile]);
  const publicKeys = yggProcessor(["public-keys", "--keys", keysFile]).stdout;
  const files = orientationCt("Doe^Jane", "axial", {
    patientId: "MRN-31",
    description: "PHANTOM",
    studyUid: newUid(),
  }).files;
  const paths = files.map((bytes, i) => {
    const path = testInfo.outputPath(`phantom-${i}.dcm`);
    writeFileSync(path, bytes);
    return path;
  });
  const { api } = project.admin.session;
  const jobs = async () =>
    (
      await api.GET("/v1/projects/{project_id}/jobs", {
        params: { path: { project_id: project.id } },
      })
    ).data?.items ?? [];

  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);

  let processorId = "";
  let token = "";
  let root = "";
  await test.step("register the processor from its descriptor file and keys", async () => {
    ({ processorId, token, root } = await registerThreshold(page, project, publicKeys));
  });

  await test.step("the upload starts a job on the new series; cancel it", async () => {
    await uploadPhantom(page, project, paths);
    await expect(page.locator('[data-guide="upload-jobs"]')).toHaveText(
      "Threshold segmentation: 1 job started.",
    );
    const [job] = await jobs();
    expect(job?.status).toBe("queued");
    expect(job?.targets).toHaveLength(1);
    expect(job?.targets[0]?.kind).toBe("series");
    const detail = (
      await api.GET("/v1/projects/{project_id}/jobs/{job_id}", {
        params: { path: { project_id: project.id, job_id: job?.id ?? "" } },
      })
    ).data;
    // The series and each of its instances, every key granted.
    expect(detail?.inputs).toHaveLength(files.length + 1);
    expect(detail?.inputs.every((input) => input.granted)).toBe(true);

    await openJobs(page, project);
    const jobRow = page.locator('[data-guide="job-row"]');
    await expect(jobRow.locator('[data-guide="job-status"]')).toHaveText("Queued");
    await jobRow.locator('[data-guide="job-toggle"]').click();
    await expect(jobRow.locator('[data-guide="job-details"]')).toContainText(
      `${files.length + 1} inputs, ${files.length + 1} granted`,
    );
    await jobRow.locator('[data-guide="job-cancel"]').click();
    await expect(jobRow.locator('[data-guide="job-status"]')).toHaveText("Cancelled");
  });

  let seriesId = "";
  await test.step("run it by hand from the workspace with a parameter", async () => {
    await visit(page, project, `/projects/${project.id}/workspace`);
    await expect(page.locator('[data-guide="worklist-tree"]')).toBeVisible();
    for (const kind of ["patient", "study"]) {
      const collapsed = page.locator(`[data-guide="worklist-${kind}"][aria-expanded="false"]`);
      while ((await collapsed.count()) > 0) await collapsed.first().getByRole("button").click();
    }
    await page.locator('[data-guide="worklist-series"]').first().click();
    seriesId = new URL(page.url()).searchParams.get("item") ?? "";
    await page.locator('[data-guide="run-processor-open"]').click();
    const dialog = page.locator('[data-guide="run-dialog"]');
    await expect(dialog.locator('[data-guide="run-target"]')).toContainText("On the series");
    // What the job will receive, each input verified inside the series.
    await expect(dialog.locator('[data-guide="run-scope"]')).toContainText(
      /The job receives 1 series and \d+ assets?\./,
    );
    await expect(dialog.locator('[data-guide="run-scope-left-out"]')).toHaveCount(0);
    const threshold = dialog.getByRole("textbox", { name: "threshold" });
    await expect(threshold).toHaveValue("300");
    await threshold.fill("340");
    await threshold.press("Tab");
    await expectNoViolations(page);
    await dialog.locator('[data-guide="run-submit"]').click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(async () => (await jobs()).filter((j) => j.status === "queued").length)
      .toBe(1);
  });

  await test.step("the processor runs the job; its log decrypts in the jobs list", async () => {
    const { stderr } = runThreshold(testInfo, keysFile, { processorId, token, root });
    await testInfo.attach("processor.log", { body: stderr, contentType: "text/plain" });
    await openJobs(page, project);
    const done = page
      .locator('[data-guide="job-row"]')
      .filter({ has: page.locator('[data-status="succeeded"]') });
    await expect(done).toHaveCount(1, { timeout: 20_000 });
    await done.locator('[data-guide="job-toggle"]').click();
    await expect(done.locator('[data-guide="job-log-line"]').first()).toContainText(
      /info: series 1 of 1: \d+ voxels above 340/,
    );
    await expect(done.locator('[data-guide="job-progress"]')).toContainText("100%");
    await expectNoViolations(page);
  });

  await test.step("the proposal in the task panel, for a member to correct", async () => {
    await visit(page, project, `/projects/${project.id}/workspace?item=${seriesId}`);
    const bone = page.locator('[data-guide="task-bone"]');
    const proposal = bone.locator('[data-guide="proposal"]');
    await expect(proposal).toContainText("Threshold segmentation 1.0.0", { timeout: 30_000 });
    await expect(proposal.getByRole("button", { name: /^(Accept|Reject)$/ })).toHaveCount(0);

    const [result] = (await project.annotations(seriesId)).filter(
      ({ row }) => row.provenance.actor.kind === "processor",
    );
    expect(result?.row.status).toBe("proposal");
    expect(result?.row.task).toBe("bone@1");
    const body = result?.payload.body as { mask: { asset: string } };
    const mask = await readVolumeFile(await project.readAsset(body.mask.asset), "nifti");
    let labelled = 0;
    for (const value of mask.scalars) if (value === 1) labelled++;
    expect(labelled).toBeGreaterThan(0);
  });

  expect(errors).toEqual([]);
});

test("pairing: a processor run elsewhere joins with a code, nothing copied by hand", async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  const { project } = await FreshProject.createActive("pairing", MANIFEST, ["Modena"]);
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await openProcessors(page, project);
  await page.locator('[data-guide="processor-entry-register"]').click();
  const dialog = page.locator('[data-guide="register-dialog"]');
  await dialog.locator('[data-guide="pairing-start"]').getByRole("button").click();
  const code = (await dialog.locator('[data-guide="pairing-code-value"]').innerText()).trim();
  expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const command = dialog.getByRole("textbox", { name: "Command" });
  await expect(command).toHaveValue(`ygg-processor pair ${code} --url ${WEB_URL}`);
  await expectNoViolations(page);

  // The operator runs what the admin read out: its keys are made, its descriptor sent.
  const keysFile = testInfo.outputPath("paired-keys.json");
  const child = spawn(
    "uv",
    [
      "run",
      "ygg-processor",
      "pair",
      code,
      "--url",
      WEB_URL,
      "--keys",
      keysFile,
      "--descriptor",
      DESCRIPTOR,
    ],
    { cwd: EXAMPLE, env: process.env },
  );
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk: Buffer) => {
    out += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    err += chunk.toString();
  });
  const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
  try {
    await expect(dialog.locator('[data-guide="register-paired"]')).toHaveText(
      "Threshold segmentation 1.0.0 is ready to connect.",
      { timeout: 90_000 },
    );
    // Nothing to paste: no descriptor, keys, token or root fields.
    await expect(dialog.getByRole("textbox", { name: "Public keys" })).toHaveCount(0);
    await expectNoViolations(page);
    await dialog.locator('[data-guide="register-submit"]').click();
    await expect(dialog.locator('[data-guide="pairing-connected"]')).toHaveText("Connected.");
    await expect(dialog.getByRole("textbox", { name: "Token" })).toHaveCount(0);
    expect(await exited, err).toBe(0);
  } finally {
    child.kill();
  }
  // It printed the settings `run` needs, and `check` passes with them.
  const settings = out.trim().split(/\s+/).slice(3);
  const flags = Object.fromEntries(
    settings.flatMap((value, i) => (i % 2 === 0 ? [[value, settings[i + 1] ?? ""]] : [])),
  );
  expect(flags["--root"]).toBe(await project.root());
  yggProcessor(["check", ...settings]);
  await dialog.locator('[data-guide="processor-token-done"]').click();
  const row = page.locator('[data-guide="processor-row"]');
  await expect(row).toContainText("Threshold segmentation 1.0.0");
  await expect(row.locator('[data-guide="processor-status"]')).toHaveText("Active");
});

test("full-project access: every member sees the badge; removing it rotates the key", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const manifest = JSON.parse(MANIFEST) as { processors: Record<string, unknown>[] };
  manifest.processors = [
    {
      id: "everything",
      trigger: "manual",
      access: "full-project",
      outputs: [{ output: "mask", task: "bone" }],
    },
  ];
  const { project } = await FreshProject.createActive("fullproc", JSON.stringify(manifest), [
    "Modena",
  ]);
  const descriptor = JSON.parse(readFileSync(DESCRIPTOR, "utf8")) as Record<string, unknown>;
  descriptor.access = "full-project";
  const descriptorFile = testInfo.outputPath("descriptor.json");
  writeFileSync(descriptorFile, JSON.stringify(descriptor));
  const keysFile = testInfo.outputPath("processor-keys.json");
  yggProcessor(["keygen", "--keys", keysFile]);
  const publicKeys = yggProcessor(["public-keys", "--keys", keysFile]).stdout;

  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.getByRole("link", { name: project.title }).click();
  await page.locator('[data-guide="project-processors"]').click();
  await page.locator('[data-guide="processors-view-connections"]').click();
  await page.locator('[data-guide="processor-entry-register"]').click();
  const dialog = page.locator('[data-guide="register-dialog"]');
  // Run by another institution: the dialog opens on a pairing code.
  await dialog.locator('[data-guide="pairing-mode"]').click();
  const chooser = page.waitForEvent("filechooser");
  await dialog.locator('[data-guide="register-descriptor-file"]').click();
  await (await chooser).setFiles(descriptorFile);
  await expect(dialog.locator('[data-guide="register-described"]')).toContainText(
    "full project access",
  );
  await dialog.getByRole("textbox", { name: "Public keys" }).fill(publicKeys);
  // Full-project access is signed only after the admin confirms what it gives away.
  const submit = dialog.locator('[data-guide="register-submit"]');
  await expect(submit).toBeDisabled();
  await dialog.locator('[data-guide="register-confirm-full"]').click();
  await submit.click();
  await dialog.locator('[data-guide="processor-token-done"]').click();
  const row = page.locator('[data-guide="processor-row"]');
  await expect(row.locator('[data-guide="processor-access"]')).toHaveText("Full project access");
  // The page shared the epoch key right after registering.
  await expect(row.locator('[data-guide="processor-share-key"]')).toHaveCount(0);
  const badge = page.locator('[data-guide="project-full-access"]');
  await expect(badge).toHaveText("Full project access: Threshold segmentation");
  const { api } = project.admin.session;
  const [listed] =
    (
      await api.GET("/v1/projects/{project_id}/processors", {
        params: { path: { project_id: project.id } },
      })
    ).data ?? [];
  expect(listed?.holdsKey).toBe(true);

  await row.locator('[data-guide="processor-remove"]').click();
  await expectNoViolations(page);
  await page.locator('[data-guide="processor-remove-confirm"]').click();
  await expect(row.locator('[data-guide="processor-status"]')).toHaveText("Revoked");
  await expect(badge).toHaveCount(0);
  const after = (
    await api.GET("/v1/projects/{project_id}", { params: { path: { project_id: project.id } } })
  ).data;
  expect(after?.epoch).toBe(2);
});

test("wizard: an entry and a task from the descriptor, registered without choosing it again", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const manifest = JSON.parse(MANIFEST) as Record<string, unknown>;
  delete manifest.processors;
  manifest.tasks = [];
  const { project } = await FreshProject.createActive("wizproc", JSON.stringify(manifest), [
    "Modena",
  ]);
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.getByRole("link", { name: project.title }).click();
  await page.locator('[data-guide="project-manifest"]').click();
  await page.locator('[data-guide="wizard-step-processors"]').click();
  await page.locator('[data-guide="manifest-start-edit"]').click();
  const chooser = page.waitForEvent("filechooser");
  await page.locator('[data-guide="wizard-processor-add"]').click();
  await (await chooser).setFiles(DESCRIPTOR);
  await expect(page.locator('[data-guide="wizard-processor-notice"]')).toHaveText(
    "Added Threshold segmentation. One task was added for its inputs and outputs (step Annotation tasks).",
  );
  const card = page.locator('[data-guide="wizard-processor"]');
  await expect(card.getByRole("textbox", { name: "ID" })).toHaveValue("threshold");
  // The descriptor runs manually or on upload: the entry runs on upload unless changed.
  await expect(card.getByRole("radio", { name: /On upload/ })).toBeChecked();
  await expectNoViolations(page);

  // The draft, as the review step exports it.
  await page.locator('[data-guide="wizard-step-review"]').click();
  await showJson(page);
  const json = page.locator('[data-guide="manifest-json"]');
  await expect(json).toBeVisible();
  const draft = JSON.parse((await json.textContent()) ?? "{}");
  expect(draft.processors).toEqual([
    {
      id: "threshold",
      trigger: "on-upload",
      access: "per-job",
      outputs: [{ output: "mask", task: "threshold-mask" }],
    },
  ]);
  expect(draft.tasks).toEqual([
    {
      id: "threshold-mask",
      name: "Threshold segmentation: mask",
      type: LABELMAP,
      level: "series",
      modality: "ct",
      config: { labels: [{ id: "foreground", name: "foreground", color: "#E5484D" }] },
    },
  ]);
  expect(readFileSync(DESCRIPTOR, "utf8")).toContain('"ygg.threshold"');

  // Published, the entry is registered with the file chosen above, kept encrypted on this
  // device: the dialog offers it, hash-checked, and asks only for the keys.
  await page.locator('[data-guide="manifest-publish"]').click();
  await page.locator('[data-guide="manifest-publish-confirm"]').click();
  await expect(page.locator('[data-guide="manifest-published"]')).toContainText(
    "Version 2 is live and published.",
  );
  const keysFile = testInfo.outputPath("processor-keys.json");
  yggProcessor(["keygen", "--keys", keysFile]);
  const publicKeys = yggProcessor(["public-keys", "--keys", keysFile]).stdout;
  await openProcessors(page, project);
  const entry = page.locator('[data-guide="processor-entry"]');
  await expect(entry).toContainText("Not registered");
  await entry.locator('[data-guide="processor-entry-register"]').click();
  const dialog = page.locator('[data-guide="register-dialog"]');
  // Run by another institution: the dialog opens on a pairing code.
  await dialog.locator('[data-guide="pairing-mode"]').click();
  const bytes = readFileSync(DESCRIPTOR);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await expect(dialog.locator('[data-guide="register-kept"]')).toContainText(sha256.slice(0, 16));
  await expect(dialog.locator('[data-guide="register-described"]')).toContainText(
    "Threshold segmentation (ygg.threshold 1.0.0)",
  );
  await expect(dialog.getByRole("textbox", { name: "Descriptor (JSON)" })).toHaveValue(
    bytes.toString("utf8"),
  );
  await dialog.getByRole("textbox", { name: "Public keys" }).fill(publicKeys);
  await expectNoViolations(page);
  await dialog.locator('[data-guide="register-submit"]').click();
  const processorId = await dialog.getByRole("textbox", { name: "Registration ID" }).inputValue();
  const token = await dialog.getByRole("textbox", { name: "Token" }).inputValue();
  const root = await dialog.getByRole("textbox", { name: "Project root" }).inputValue();
  await dialog.locator('[data-guide="processor-token-done"]').click();
  await expect(page.locator('[data-guide="processor-row"]')).toContainText(
    "Threshold segmentation 1.0.0",
  );

  // Its proposal is named after the verified descriptor.
  const files = orientationCt("Doe^John", "axial", {
    patientId: "MRN-65",
    description: "PHANTOM",
    studyUid: newUid(),
  }).files;
  const paths = files.map((file, i) => {
    const path = testInfo.outputPath(`wizard-phantom-${i}.dcm`);
    writeFileSync(path, file);
    return path;
  });
  await uploadPhantom(page, project, paths);
  await expect(page.locator('[data-guide="upload-jobs"]')).toHaveText(
    "Threshold segmentation: 1 job started.",
  );
  const { stderr } = runThreshold(testInfo, keysFile, { processorId, token, root });
  await testInfo.attach("processor.log", { body: stderr, contentType: "text/plain" });
  const [job] =
    (
      await project.admin.session.api.GET("/v1/projects/{project_id}/jobs", {
        params: { path: { project_id: project.id } },
      })
    ).data?.items ?? [];
  expect(job?.status).toBe("succeeded");
  await visit(page, project, `/projects/${project.id}/workspace?item=${job?.targets[0]?.id}`);
  const proposal = page.locator('[data-guide="task-threshold-mask"] [data-guide="proposal"]');
  await expect(proposal.locator('[data-guide="proposal-author"]')).toHaveText(
    "Threshold segmentation 1.0.0",
    { timeout: 30_000 },
  );
});

test("a NIfTI series: its geometry is written at upload, the processor reads on it", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const manifest = JSON.parse(MANIFEST) as { modalities: Record<string, unknown>[] };
  manifest.modalities = [
    {
      id: "ct",
      plugin: "ygg.volume@1",
      name: "CT",
      formats: ["dicom", "nifti"],
      deid: { profile: "ps3.15-basic", options: ["clean-descriptors"] },
      layout: "mpr",
    },
  ];
  const { project } = await FreshProject.createActive("procnifti", JSON.stringify(manifest), [
    "Modena",
  ]);
  const keysFile = testInfo.outputPath("processor-keys.json");
  yggProcessor(["keygen", "--keys", keysFile]);
  const publicKeys = yggProcessor(["public-keys", "--keys", keysFile]).stdout;
  // Left-handed (qform, qfac −1) and gzipped: the header is read without its voxels.
  const phantom = gzipSync(orientationPhantom("qform-rps"));
  const path = testInfo.outputPath("phantom-rps.nii.gz");
  writeFileSync(path, phantom);
  const { geometry } = await readVolumeFile(new Uint8Array(phantom), "nifti");
  const { api } = project.admin.session;

  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  const registration = await registerThreshold(page, project, publicKeys);

  await test.step("upload it: the on-upload job runs on the series' geometry", async () => {
    await uploadPhantom(page, project, [path]);
    await expect(page.locator('[data-guide="upload-jobs"]')).toHaveText(
      "Threshold segmentation: 1 job started.",
    );
    const { stderr } = runThreshold(testInfo, keysFile, registration);
    await testInfo.attach("processor.log", { body: stderr, contentType: "text/plain" });
    await openJobs(page, project);
    const done = page
      .locator('[data-guide="job-row"]')
      .filter({ has: page.locator('[data-status="succeeded"]') });
    await expect(done).toHaveCount(1, { timeout: 20_000 });
    await done.locator('[data-guide="job-toggle"]').click();
    // No warning that the series lacked a geometry (the SDK's fallback).
    const lines = done.locator('[data-guide="job-log-line"]');
    await expect(lines.first()).toContainText(/info: series 1 of 1: \d+ voxels above 300/);
    await expect(lines.filter({ hasText: "warning" })).toHaveCount(0);
  });

  await test.step("the proposal's mask lies on the file's geometry", async () => {
    const [job] =
      (
        await api.GET("/v1/projects/{project_id}/jobs", {
          params: { path: { project_id: project.id } },
        })
      ).data?.items ?? [];
    const seriesId = job?.targets[0]?.id ?? "";
    await visit(page, project, `/projects/${project.id}/workspace?item=${seriesId}`);
    const proposal = page.locator('[data-guide="task-bone"] [data-guide="proposal"]');
    await expect(proposal).toContainText("Threshold segmentation 1.0.0", { timeout: 30_000 });

    const [result] = (await project.annotations(seriesId)).filter(
      ({ row }) => row.provenance.actor.kind === "processor",
    );
    expect(result?.row.status).toBe("proposal");
    const body = result?.payload.body as { mask: { asset: string } };
    const mask = await readVolumeFile(await project.readAsset(body.mask.asset), "nifti");
    expect(sameGeometry(mask.geometry, geometry)).toBe(true);
    let labelled = 0;
    for (const value of mask.scalars) if (value === 1) labelled++;
    expect(labelled).toBeGreaterThan(0);
  });

  expect(errors).toEqual([]);
});

/**
 * The superadmin's half of the catalog test: offers `descriptor` with an image and a note, and
 * returns their page on the console's Processors section.
 */
async function offerInCatalog(
  browser: Browser,
  descriptor: string,
  unique: string,
  publicKeys?: string,
): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signInAsSuperadmin(page);
  await page.locator('[data-guide="console-nav-processors"]').click();
  await expect(page.getByRole("heading", { name: "Processors" })).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await page.locator('[data-guide="console-catalog-add"]').click();
  await (await chooser).setFiles(descriptor);
  const dialog = page.locator('[data-guide="catalog-add-dialog"]');
  await expect(dialog.locator('[data-guide="catalog-details"]')).toContainText(
    "ygg.threshold 1.0.0",
  );
  await expect(dialog).toContainText("Unverified catalog entry");
  const image = dialog.getByRole("textbox", { name: "Container image (optional)" });
  await image.fill("ghcr.io/example/ygg-threshold:1.0.0");
  await expect(dialog.locator('[data-guide="catalog-add-submit"]')).toBeDisabled();
  await image.fill(`ghcr.io/example/ygg-threshold:1.0.0@sha256:${"0a".repeat(32)}`);
  await dialog
    .getByRole("textbox", { name: "Note (optional)" })
    .fill(`Run it yourself, or ask the lab (${unique}).`);
  if (publicKeys) {
    await dialog.getByRole("textbox", { name: "Public keys (optional)" }).fill(publicKeys);
  }
  await expectNoViolations(page);
  await dialog.locator('[data-guide="catalog-add-submit"]').click();
  const entry = page.locator('[data-guide="console-catalog-entry"]', { hasText: unique });
  await expect(dialog).toHaveCount(0);
  // Added: the details hold the note; the badge names the institution, never "verified".
  await entry.locator('[data-guide="catalog-details-toggle"] summary').click();
  await expect(entry.locator('[data-guide="catalog-note"]')).toContainText(unique);
  await expect(entry.locator('[data-guide="catalog-offered"]')).toHaveText(
    `Offered by ${INSTITUTION}`,
  );
  await expect(entry.locator('[data-guide="console-catalog-run-here"]')).toHaveCount(
    publicKeys ? 1 : 0,
  );
  await expectNoViolations(page);
  return page;
}

/**
 * `ygg-processor run --claim` of the threshold example: no registration ID, token or root, only
 * its keys and the web app's origin. Stopped (SIGINT, finishing its jobs) once `done` resolves;
 * returns what it logged.
 */
async function runClaiming(
  testInfo: TestInfo,
  keysFile: string,
  descriptor: string,
  done: () => Promise<void>,
): Promise<string> {
  const work = testInfo.outputPath("claim-work");
  const state = testInfo.outputPath("claim-state");
  mkdirSync(work, { recursive: true });
  mkdirSync(state, { recursive: true });
  const child = spawn("uv", ["run", "ygg-processor", "run", "threshold:process", "--wait", "5"], {
    cwd: EXAMPLE,
    env: {
      ...process.env,
      YGG_PROCESSOR_URL: WEB_URL,
      YGG_PROCESSOR_CLAIM: "1",
      YGG_PROCESSOR_KEYS: keysFile,
      YGG_PROCESSOR_DESCRIPTOR: descriptor,
      YGG_PROCESSOR_STATE: `${state}/trust.json`,
      YGG_PROCESSOR_WORK_DIR: work,
    },
  });
  let log = "";
  child.stderr.on("data", (chunk: Buffer) => {
    log += chunk.toString();
  });
  const exited = new Promise<void>((resolve) => child.on("exit", () => resolve()));
  try {
    await done();
  } finally {
    child.kill("SIGINT");
    await exited;
  }
  return log;
}

test("catalog: a superadmin offers a processor; a project adds, registers and runs it", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(300_000);
  // The threshold descriptor with a description of this run: its own bytes, so a retry or another
  // run's entry is never a duplicate, and the processor runs with exactly these bytes.
  const unique = `catalog-${Date.now().toString(36)}`;
  const descriptor = testInfo.outputPath("catalog-descriptor.json");
  const document = JSON.parse(readFileSync(DESCRIPTOR, "utf8")) as Record<string, unknown>;
  writeFileSync(
    descriptor,
    `${JSON.stringify({ ...document, description: `Offered in ${unique}.` }, null, 2)}\n`,
  );
  const consolePage = await offerInCatalog(browser, descriptor, unique);

  const manifest = JSON.parse(MANIFEST) as Record<string, unknown>;
  delete manifest.processors;
  manifest.tasks = [];
  const { project } = await FreshProject.createActive("catproc", JSON.stringify(manifest), [
    "Modena",
  ]);
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  // Every page names the institution and credits the software's developer.
  await expect(page.locator('[data-guide="institution"]')).toHaveText(INSTITUTION);
  const credit = page.locator('[data-guide="developed-by"]');
  await expect(credit).toHaveText(/^Developed by AImageLab/);
  await expect(credit).toHaveAttribute("href", "https://aimagelab.unimore.it");
  await page.getByRole("link", { name: project.title }).click();
  await page.locator('[data-guide="project-manifest"]').click();
  await page.locator('[data-guide="wizard-step-processors"]').click();
  await page.locator('[data-guide="manifest-start-edit"]').click();
  const offered = page.locator('[data-guide="wizard-catalog-entry"]', { hasText: unique });
  await offered.locator('[data-guide="catalog-details-toggle"] summary').click();
  await expect(offered.locator('[data-guide="catalog-image"]')).toContainText("@sha256:0a0a");
  await expectNoViolations(page);
  await offered.locator('[data-guide="wizard-catalog-add"]').click();
  await expect(page.locator('[data-guide="wizard-processor-notice"]')).toHaveText(
    "Added Threshold segmentation. One task was added for its inputs and outputs (step Annotation tasks).",
  );
  // Added once: the catalog says so instead of offering it again.
  await expect(offered.locator('[data-guide="wizard-catalog-added"]')).toHaveText(
    "In the manifest",
  );
  await expect(offered.locator('[data-guide="wizard-catalog-add"]')).toHaveCount(0);
  const card = page.locator('[data-guide="wizard-processor"]');
  await expect(card.getByRole("textbox", { name: "ID" })).toHaveValue("threshold");
  await expect(card.getByRole("radio", { name: /On upload/ })).toBeChecked();
  await page.locator('[data-guide="wizard-step-review"]').click();
  await page.locator('[data-guide="manifest-publish"]').click();
  await page.locator('[data-guide="manifest-publish-confirm"]').click();
  await expect(page.locator('[data-guide="manifest-published"]')).toContainText(
    "Version 2 is live and published.",
  );

  // Registered as any processor: the catalog's exact bytes (kept on this device when picked)
  // and the operator's public keys, signed here.
  const keysFile = testInfo.outputPath("processor-keys.json");
  yggProcessor(["keygen", "--keys", keysFile]);
  const publicKeys = yggProcessor(["public-keys", "--keys", keysFile]).stdout;
  await openProcessors(page, project);
  const entry = page.locator('[data-guide="processor-entry"]');
  await entry.locator('[data-guide="processor-entry-register"]').click();
  const dialog = page.locator('[data-guide="register-dialog"]');
  // Run by another institution: the dialog opens on a pairing code.
  await dialog.locator('[data-guide="pairing-mode"]').click();
  const sha256 = createHash("sha256").update(readFileSync(descriptor)).digest("hex");
  await expect(dialog.locator('[data-guide="register-kept"]')).toContainText(sha256.slice(0, 16));
  await dialog.getByRole("textbox", { name: "Public keys" }).fill(publicKeys);
  await dialog.locator('[data-guide="register-submit"]').click();
  const processorId = await dialog.getByRole("textbox", { name: "Registration ID" }).inputValue();
  const token = await dialog.getByRole("textbox", { name: "Token" }).inputValue();
  const root = await dialog.getByRole("textbox", { name: "Project root" }).inputValue();
  await dialog.locator('[data-guide="processor-token-done"]').click();
  const row = page.locator('[data-guide="processor-row"]');
  await expect(row).toContainText("Threshold segmentation 1.0.0");
  await expect(row.locator('[data-guide="processor-descriptor-alert"]')).toHaveCount(0);

  // A job on upload, which the processor runs with the catalog's descriptor file.
  const files = orientationCt("Doe^John", "axial", {
    patientId: "MRN-79",
    description: "PHANTOM",
    studyUid: newUid(),
  }).files;
  const paths = files.map((file, i) => {
    const path = testInfo.outputPath(`catalog-phantom-${i}.dcm`);
    writeFileSync(path, file);
    return path;
  });
  await uploadPhantom(page, project, paths);
  await expect(page.locator('[data-guide="upload-jobs"]')).toHaveText(
    "Threshold segmentation: 1 job started.",
  );
  const { stderr } = runThreshold(testInfo, keysFile, { processorId, token, root }, descriptor);
  await testInfo.attach("processor.log", { body: stderr, contentType: "text/plain" });
  const [job] =
    (
      await project.admin.session.api.GET("/v1/projects/{project_id}/jobs", {
        params: { path: { project_id: project.id } },
      })
    ).data?.items ?? [];
  expect(job?.status).toBe("succeeded");

  // Withdrawn, it is no longer offered; the project keeps its processor.
  const offeredEntry = consolePage.locator('[data-guide="console-catalog-entry"]', {
    hasText: unique,
  });
  await offeredEntry.locator('[data-guide="console-catalog-withdraw"]').click();
  await consolePage.locator('[data-guide="catalog-withdraw-confirm"]').click();
  // The view widens to every entry, so the withdrawn one stays in sight, marked.
  await expect(offeredEntry).toHaveAttribute("data-state", "withdrawn");
  // The console lists what is on offer unless asked for withdrawn entries.
  await consolePage.getByRole("button", { name: /\bShow\b/ }).click();
  await consolePage.getByRole("option", { name: "Offered" }).click();
  await expect(offeredEntry).toHaveCount(0);
  await consolePage.getByRole("button", { name: /\bShow\b/ }).click();
  await consolePage.getByRole("option", { name: "Withdrawn" }).click();
  await expect(offeredEntry).toHaveAttribute("data-state", "withdrawn");
  await openProcessors(page, project);
  await expect(page.locator('[data-guide="processor-row"]')).toContainText("Active");
  await expect(
    page.locator('[data-guide="processors-catalog-entry"]', { hasText: unique }),
  ).toHaveCount(0);

  // Withdrawn, it can be deleted for good; the project keeps its processor.
  await offeredEntry.locator('[data-guide="console-catalog-delete"]').click();
  await consolePage.locator('[data-guide="catalog-delete-confirm"]').click();
  await expect(offeredEntry).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-guide="processor-row"]')).toContainText("Active");
});

test("catalog: a processor the installation runs is registered by publishing and claims it", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(300_000);
  const unique = `claim-${Date.now().toString(36)}`;
  const descriptor = testInfo.outputPath("claim-descriptor.json");
  const document = JSON.parse(readFileSync(DESCRIPTOR, "utf8")) as Record<string, unknown>;
  writeFileSync(
    descriptor,
    `${JSON.stringify({ ...document, description: `Run in ${unique}.` }, null, 2)}\n`,
  );
  const keysFile = testInfo.outputPath("claim-keys.json");
  yggProcessor(["keygen", "--keys", keysFile]);
  const publicKeys = yggProcessor(["public-keys", "--keys", keysFile]).stdout;
  await offerInCatalog(browser, descriptor, unique, publicKeys);

  const manifest = JSON.parse(MANIFEST) as Record<string, unknown>;
  delete manifest.processors;
  manifest.tasks = [];
  const { project } = await FreshProject.createActive("claimproc", JSON.stringify(manifest), [
    "Modena",
  ]);
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.getByRole("link", { name: project.title }).click();
  await page.locator('[data-guide="project-manifest"]').click();
  await page.locator('[data-guide="wizard-step-processors"]').click();
  await page.locator('[data-guide="manifest-start-edit"]').click();
  const offered = page.locator('[data-guide="wizard-catalog-entry"]', { hasText: unique });
  await offered.locator('[data-guide="wizard-catalog-add"]').click();
  await page.locator('[data-guide="wizard-step-review"]').click();
  await page.locator('[data-guide="manifest-publish"]').click();
  await page.locator('[data-guide="manifest-publish-confirm"]').click();
  await expect(page.locator('[data-guide="manifest-published"]')).toContainText(
    "Version 2 is live and published.",
  );
  // Publishing registered it: nothing waits for the register dialog.
  await expect(page.locator('[data-guide="processors-unregistered"]')).toHaveCount(0);
  await openProcessors(page, project);
  const row = page.locator('[data-guide="processor-row"]');
  await expect(row).toContainText("Threshold segmentation 1.0.0");
  await expect(row).toContainText("Active");
  await expect(page.locator('[data-guide="processor-entry-register"]')).toHaveCount(0);
  await expectNoViolations(page);

  // A job on upload, which the processor runs once it has claimed the registration.
  const files = orientationCt("Doe^Jane", "axial", {
    patientId: "MRN-80",
    description: "PHANTOM",
    studyUid: newUid(),
  }).files;
  const paths = files.map((file, i) => {
    const path = testInfo.outputPath(`claim-phantom-${i}.dcm`);
    writeFileSync(path, file);
    return path;
  });
  await uploadPhantom(page, project, paths);
  const jobs = async () =>
    (
      await project.admin.session.api.GET("/v1/projects/{project_id}/jobs", {
        params: { path: { project_id: project.id } },
      })
    ).data?.items ?? [];
  const log = await runClaiming(testInfo, keysFile, descriptor, () =>
    expect
      .poll(async () => (await jobs())[0]?.status, { timeout: 120_000, intervals: [1000] })
      .toBe("succeeded"),
  );
  await testInfo.attach("processor.log", { body: log, contentType: "text/plain" });
  expect(log).toContain("claimed");
});
