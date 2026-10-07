/**
 * Processors from the web app (WP-31), with the SDK's threshold processor
 * (`sdk/python-processor/examples/threshold`) run against the suite's API:
 *
 * - an admin registers it from the descriptor file and the operator's public keys, and gets its
 *   token once;
 * - uploading a CT series fires the on-upload trigger: a job with exactly the series' keys
 *   granted, which the admin cancels from the jobs list;
 * - a manual run from the workspace with a parameter from the descriptor's form, after the
 *   dialog shows what the job receives (each input verified inside the series, WP-49), which the
 *   processor runs; its signed log decrypts in the jobs list and its signed proposal, accepted
 *   in the task panel, is the threshold's mask;
 * - the setup wizard's Processors step adds an entry, and a task for its output, from a
 *   descriptor.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { readVolumeFile } from "../../../packages/cornerstone/src/volumeFile.ts";
import { newUid, orientationCt } from "../../../scripts/seed/synthetic.ts";
import { expectNoViolations } from "./axe.ts";
import { API_PORT } from "./env.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockWithRecoveryCode } from "./helpers.ts";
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
async function visit(page: Page, project: FreshProject, path: string) {
  await page.goto(path);
  await page.getByRole("textbox", { name: "Recovery code" }).fill(project.admin.recoveryCode);
  await page.getByRole("button", { name: "Unlock with recovery code" }).click();
  await page.getByRole("button", { name: "Not now" }).click();
}

async function uploadPhantom(page: Page, project: FreshProject, paths: string[]) {
  await visit(page, project, `/projects/${project.id}`);
  await page.locator('[data-guide="project-upload"]').click();
  const chooser = page.waitForEvent("filechooser");
  await page.locator('[data-guide="upload-choose-files"]').click();
  await (await chooser).setFiles(paths);
  await expect(page.locator('[data-guide="upload-scan"]')).toContainText(`${paths.length} files`);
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

async function openProcessors(page: Page, project: FreshProject) {
  await visit(page, project, `/projects/${project.id}/processors`);
  await expect(page.locator('[data-guide="processors-panel"]')).toBeVisible();
}

test("processors: register, run on upload and by hand, accept the proposal", async ({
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
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);

  let processorId = "";
  let token = "";
  let root = "";
  await test.step("register the processor from its descriptor file and keys", async () => {
    await openProcessors(page, project);
    const entry = page.locator('[data-guide="processor-entry"]');
    await expect(entry).toContainText("Entry threshold");
    await expect(entry).toContainText("Not registered");
    await entry.locator('[data-guide="processor-entry-register"]').click();
    const dialog = page.locator('[data-guide="register-dialog"]');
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
    processorId = await id.inputValue();
    token = await dialog.getByRole("textbox", { name: "Token" }).inputValue();
    expect(token).toMatch(/^yggp_/);
    // The processor's trust anchor (WP-48): the hash of the project's genesis record.
    root = await dialog.getByRole("textbox", { name: "Project root" }).inputValue();
    expect(root).toBe(await project.root());
    await dialog.locator('[data-guide="processor-token-done"]').click();
    const row = page.locator('[data-guide="processor-row"]');
    await expect(row).toContainText("Threshold segmentation 1.0.0");
    // The served descriptor checks against the signed record: no alert.
    await expect(row.locator('[data-guide="processor-name"]')).toBeVisible();
    await expect(row.locator('[data-guide="processor-descriptor-alert"]')).toHaveCount(0);
    await expect(row.locator('[data-guide="processor-status"]')).toHaveText("Active");
    await expect(row).toContainText("Runs on upload");
    await expect(row.locator('[data-guide="processor-access"]')).toHaveText("Per-job access");
  });

  await test.step("the upload starts a job on the new series; cancel it", async () => {
    await uploadPhantom(page, project, paths);
    await expect(page.locator('[data-guide="upload-jobs"]')).toHaveText(
      "Threshold segmentation: 1 job started on the new data.",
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

    await openProcessors(page, project);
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
    // What the job will receive, each input verified inside the series (WP-49).
    await expect(dialog.locator('[data-guide="run-scope"]')).toContainText(
      /The job receives 0 patients, 0 studies, 1 series, \d+ assets? and 0 annotations\./,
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
    const state = testInfo.outputPath("processor-state.json");
    const work = testInfo.outputPath("work");
    mkdirSync(work, { recursive: true });
    const { stderr } = yggProcessor(["run", "threshold:process", "--once", "--wait", "5"], {
      YGG_PROCESSOR_URL: `http://127.0.0.1:${API_PORT}`,
      YGG_PROCESSOR_ID: processorId,
      YGG_PROCESSOR_TOKEN: token,
      YGG_PROCESSOR_KEYS: keysFile,
      YGG_PROCESSOR_DESCRIPTOR: DESCRIPTOR,
      YGG_PROCESSOR_ROOT: root,
      YGG_PROCESSOR_STATE: state,
      YGG_PROCESSOR_WORK_DIR: work,
    });
    await testInfo.attach("processor.log", { body: stderr, contentType: "text/plain" });
    await openProcessors(page, project);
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

  await test.step("accept the proposal in the task panel", async () => {
    await visit(page, project, `/projects/${project.id}/workspace?item=${seriesId}`);
    const bone = page.locator('[data-guide="task-bone"]');
    const proposal = bone.locator('[data-guide="proposal"]');
    await expect(proposal).toContainText("Processor threshold 1.0.0", { timeout: 30_000 });
    await expect(proposal.locator('[data-guide="proposal-status"]')).toHaveText("Proposal");
    await proposal.locator('[data-guide="proposal-accept"]').click();
    await page.locator('[data-guide="verdict-confirm"]').click();
    await expect(proposal.locator('[data-guide="proposal-status"]')).toHaveText("Accepted");

    const [result] = (await project.annotations(seriesId)).filter(
      ({ row }) => row.provenance.actor.kind === "processor",
    );
    expect(result?.row.status).toBe("accepted");
    expect(result?.row.task).toBe("bone@1");
    const body = result?.payload.body as { mask: { asset: string } };
    const mask = await readVolumeFile(await project.readAsset(body.mask.asset), "nifti");
    let labelled = 0;
    for (const value of mask.scalars) if (value === 1) labelled++;
    expect(labelled).toBeGreaterThan(0);
  });

  expect(errors).toEqual([]);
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
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  await page.getByRole("link", { name: project.title }).click();
  await page.locator('[data-guide="project-processors"]').click();
  await page.locator('[data-guide="processor-entry-register"]').click();
  const dialog = page.locator('[data-guide="register-dialog"]');
  const chooser = page.waitForEvent("filechooser");
  await dialog.locator('[data-guide="register-descriptor-file"]').click();
  await (await chooser).setFiles(descriptorFile);
  await expect(dialog.locator('[data-guide="register-described"]')).toContainText(
    "full-project access",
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
  await expect(badge).toHaveText("Processor with full project access: Threshold segmentation");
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

test("wizard: a processor entry and a task for its output, from the descriptor", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const manifest = JSON.parse(MANIFEST) as Record<string, unknown>;
  delete manifest.processors;
  manifest.tasks = [];
  const { project } = await FreshProject.createActive("wizproc", JSON.stringify(manifest), [
    "Modena",
  ]);
  await signInWithOtp(page, project.admin.email);
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  await page.getByRole("link", { name: project.title }).click();
  await page.locator('[data-guide="project-manifest"]').click();
  await page.locator('[data-guide="wizard-step-processors"]').click();
  await page.locator('[data-guide="manifest-start-edit"]').click();
  const chooser = page.waitForEvent("filechooser");
  await page.locator('[data-guide="wizard-processor-add"]').click();
  await (await chooser).setFiles(DESCRIPTOR);
  await expect(page.locator('[data-guide="wizard-processor-notice"]')).toHaveText(
    "Added Threshold segmentation. One task was added for its outputs (step Annotation tasks).",
  );
  const card = page.locator('[data-guide="wizard-processor"]');
  await expect(card.getByRole("textbox", { name: "ID" })).toHaveValue("threshold");
  await card.getByText("On upload: the uploader's app runs it on new series").click();
  await expect(card.getByRole("radio", { name: /On upload/ })).toBeChecked();
  await expectNoViolations(page);

  // The draft, as the review step exports it.
  await page.locator('[data-guide="wizard-step-review"]').click();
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
});
