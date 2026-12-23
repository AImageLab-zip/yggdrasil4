import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { decryptAsset, deriveObjectKey, epochSecret, ready } from "@yggdrasil/crypto";
import { readPart10 } from "@yggdrasil/deid";
import { SEED_PASSWORD } from "../../../scripts/seed/project.ts";
import { ctSeries, newUid } from "../../../scripts/seed/synthetic.ts";
import { WEB_URL } from "./env.ts";
import { FreshProject, openRowMeta } from "./fresh.ts";
import { createUser, readOtp, signInWithDevice, uniqueEmail } from "./helpers.ts";
import { openSeries } from "./phantom.ts";

// The `ygg` command line: signed in by email code and the data password,
// it de-identifies, encrypts and uploads a folder of DICOM files; an interrupted upload resumes
// without duplicates, and the result opens in the web app like a browser's upload. Running it
// again sends only files it has not stored, with its kept state or without (re-upload matching).

const ROOT = new URL("../../../", import.meta.url).pathname;
const MAIN = join(ROOT, "apps/cli/src/main.ts");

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
  tasks: [],
});

const REAL_NAME = "Rossi^Maria";
const REAL_ID = "MRN-CLI-7";

/** A running `ygg` process: its stderr as lines, its stdin, and its exit code. */
class Ygg {
  readonly process: ChildProcess;
  readonly lines: string[] = [];
  private buffer = "";
  readonly exited: Promise<number>;

  constructor(args: readonly string[], configDir: string, env: Record<string, string> = {}) {
    // The compiled binary when CI built one, else the sources through Deno.
    const binary = process.env.YGG_CLI_BINARY;
    const [program, prefix] = binary ? [binary, []] : ["deno", ["run", "-A", MAIN]];
    this.process = spawn(program, [...prefix, ...args], {
      cwd: ROOT,
      env: { ...process.env, ...env, YGG_CONFIG_DIR: configDir, NO_COLOR: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const take = (chunk: Buffer) => {
      this.buffer += chunk.toString("utf8");
      const parts = this.buffer.split("\n");
      this.buffer = parts.pop() ?? "";
      this.lines.push(...parts);
    };
    this.process.stderr?.on("data", take);
    this.process.stdout?.on("data", take);
    this.exited = new Promise((resolve) =>
      this.process.on("exit", (code, signal) => resolve(code ?? (signal ? 128 : 1))),
    );
  }

  /** The text so far, with a prompt not yet ended by a newline. */
  get text(): string {
    return [...this.lines, this.buffer].join("\n");
  }

  /** Waits until the output matches `pattern`; returns the match. */
  async waitFor(pattern: RegExp, timeout = 60_000): Promise<RegExpExecArray> {
    await expect
      .poll(() => pattern.test(this.text), { message: `${pattern} in:\n${this.text}`, timeout })
      .toBe(true);
    const match = pattern.exec(this.text);
    if (!match) throw new Error(`${pattern} matched, then did not`);
    return match;
  }

  write(line: string): void {
    this.process.stdin?.write(`${line}\n`);
  }

  async code(timeout = 120_000): Promise<number> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<number>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`ygg did not exit:\n${this.text}`)), timeout);
    });
    try {
      return await Promise.race([this.exited, late]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** `ygg login`: the email code, then the data password (specs/ygg1 §11.3), with no approval. */
async function login(email: string, configDir: string): Promise<void> {
  const asked = new Date(Date.now() - 1000);
  const ygg = new Ygg(["login", "--server", WEB_URL, "--email", email], configDir);
  await ygg.waitFor(/Code from the email: /);
  ygg.write(await readOtp(email, asked));
  await ygg.waitFor(/Data password: /);
  ygg.write("not the data password");
  await ygg.waitFor(/Wrong password\. Try again\./);
  ygg.write(SEED_PASSWORD);
  expect(await ygg.code()).toBe(0);
  expect(ygg.text).toContain("This machine can now open your end-to-end encrypted projects.");
  expect(ygg.text).not.toContain("/security?approve=");
}

test("the ygg command line uploads a folder that opens in the web app, resuming after a stop", async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  const { project } = await FreshProject.createActive("cli", MANIFEST, ["Modena"]);
  const configDir = testInfo.outputPath("config");
  const folder = testInfo.outputPath("dataset");
  mkdirSync(join(folder, "batch-1"), { recursive: true });
  // Thirteen slices, the last one added to the folder after the upload finished.
  const ct = ctSeries(REAL_NAME, {
    slices: 13,
    size: 32,
    description: "CHEST CT",
    patientId: REAL_ID,
    studyUid: newUid(),
    studyDate: "20240301",
  });
  const slice = (i: number) => {
    const bytes = ct.files[i];
    if (!bytes) throw new Error(`no slice ${i}`);
    writeFileSync(join(folder, "batch-1", `slice-${String(i).padStart(2, "0")}.dcm`), bytes);
  };
  for (let i = 0; i < 12; i++) slice(i);
  writeFileSync(join(folder, ".DS_Store"), "hidden");
  const mapping = testInfo.outputPath("mapping.csv");

  await signInWithDevice(page, project.admin.email, project.admin.device);
  await login(project.admin.email, configDir);

  // The mapping file lacks the patient: nothing is sent.
  writeFileSync(mapping, "real_id,pseudonym\r\nSOMEONE-ELSE,CLI-999\r\n");
  const args = ["upload", folder, "--project", project.id, "--mapping", mapping, "--batch", "4"];
  const upload = (...extra: string[]) => new Ygg([...args, ...extra], configDir);
  const refused = upload();
  expect(await refused.code()).toBe(1);
  expect(refused.text).toContain(`patient ${REAL_ID} has no pseudonym in the mapping file`);

  // A dry run with a pseudonym assigned: the plan, nothing sent, the mapping file unchanged.
  const dry = upload("--assign", "CLI-", "--dry-run");
  expect(await dry.code()).toBe(0);
  expect(dry.text).toContain("1 patient, 1 series, 12 files");
  expect(dry.text).toContain("CLI-0001: 1 study");
  expect(dry.text).toContain("baseline ct: CHEST CT (12 files)");
  expect(readFileSync(mapping, "utf8")).not.toContain(REAL_ID);

  // Stopped after the first batch of four, as Ctrl+C would.
  const first = new Ygg([...args, "--assign", "CLI-"], configDir, {
    YGG_CLI_INTERRUPT_AFTER_BATCHES: "1",
  });
  expect(await first.code()).toBe(130);
  expect(first.text).toContain("CHEST CT: 4 of 12 files stored");
  expect(first.text).not.toContain("CHEST CT: 8 of 12 files stored");
  expect(first.text).toContain("Interrupted. Run the same command again to resume.");
  expect(readFileSync(mapping, "utf8")).toContain(`${REAL_ID},CLI-0001`);

  // Run again: the same rows, only the rest of the files.
  const second = upload();
  expect(await second.code()).toBe(0);
  expect(second.text).toContain("Continuing the earlier upload of this folder");
  expect(second.text).toContain("CHEST CT: 12 of 12 files stored");
  expect(second.text).toContain("Uploaded 1 series.");

  // On the server: one patient, study and series, twelve de-identified instances.
  await ready();
  if (!project.epoch) throw new Error("no epoch key");
  const secret = await epochSecret(project.id, project.epoch);
  const { api } = project.admin.session;
  const params = { params: { path: { project_id: project.id } } };
  const patients = (await api.GET("/v1/projects/{project_id}/patients", params)).data?.items ?? [];
  expect(patients.map((row) => openRowMeta(project.id, secret, "patient", row).pseudonym)).toEqual([
    "CLI-0001",
  ]);
  const series = (await api.GET("/v1/projects/{project_id}/series", params)).data?.items ?? [];
  expect(series).toHaveLength(1);
  expect(series[0]?.assetCount).toBe(12);
  const seriesMeta = openRowMeta(
    project.id,
    secret,
    "series",
    series[0] as NonNullable<(typeof series)[0]>,
  );
  expect(seriesMeta.geometry?.dimensions).toEqual([32, 32, 12]);
  const assets = (await api.GET("/v1/projects/{project_id}/assets", params)).data?.items ?? [];
  const sources = assets.filter((asset) => asset.role === "source" && !asset.deletedAt);
  expect(sources.filter((asset) => asset.state === "complete")).toHaveLength(12);
  const asset = sources[0];
  if (!asset) throw new Error("no asset");
  const urls = await api.POST("/v1/projects/{project_id}/assets/downloads", {
    ...params,
    body: { ids: [asset.id] },
  });
  const url = urls.data?.downloads[0]?.url;
  if (!url) throw new Error("no download URL");
  const container = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const plaintext = await decryptAsset(deriveObjectKey(secret, asset.id), asset.id, container);
  expect(readPart10(plaintext).dict["00100020"]?.Value?.[0]).toBe("CLI-0001");
  const text = new TextDecoder("latin1").decode(plaintext);
  expect(text).not.toContain(REAL_ID);
  expect(text).not.toContain("Rossi");

  // In the web app: the series opens in the viewer.
  await page.goto("/");
  await openSeries(page, project);
  await expect(page.locator('[data-guide="worklist-patient"]')).toContainText("CLI-0001");

  // Run again: everything is stored, nothing is sent.
  const again = upload();
  expect(await again.code()).toBe(0);
  expect(again.text).toContain("Nothing new to upload: 1 series already stored, not sent again.");
  // Without the kept state, the stored instances are found by their remapped UIDs.
  const restarted = upload("--restart");
  expect(await restarted.code()).toBe(0);
  expect(restarted.text).toContain("Nothing new to upload: 1 series already stored");
  // A file added to the folder goes into the same series, alone.
  slice(12);
  const added = upload();
  expect(await added.code()).toBe(0);
  expect(added.text).toContain("CHEST CT: 13 of 13 files stored");
  expect(added.text).toContain("Uploaded 1 series.");
  const after13 = (await api.GET("/v1/projects/{project_id}/series", params)).data?.items ?? [];
  expect(after13.filter((row) => !row.deletedAt)).toHaveLength(1);
  expect(after13[0]?.assetCount).toBe(13);
  const meta13 = openRowMeta(
    project.id,
    secret,
    "series",
    after13[0] as NonNullable<(typeof after13)[0]>,
  );
  expect(meta13.geometry?.dimensions).toEqual([32, 32, 13]);

  // Signed out, the machine stays trusted; `--forget` deletes its key.
  const out = new Ygg(["logout", "--forget"], configDir);
  expect(await out.code()).toBe(0);
  const after = new Ygg(["whoami"], configDir);
  expect(await after.code()).toBe(2);
  expect(after.text).toContain("Not signed in");
});

test("in a server-encrypted project the command line asks for the emailed code alone", async ({
  browser: _,
}, testInfo) => {
  test.setTimeout(180_000);
  const { project } = await FreshProject.createActive("cli-server", MANIFEST, ["Modena"], {
    open: true,
  });
  // Somebody who never opened the web app: no keys, no data password.
  const email = createUser(uniqueEmail("cli-person"));
  await project.invite(email, "admin");
  const configDir = testInfo.outputPath("config");
  const asked = new Date(Date.now() - 1000);
  const signIn = new Ygg(["login", "--server", WEB_URL, "--email", email], configDir);
  await signIn.waitFor(/Code from the email: /);
  signIn.write(await readOtp(email, asked));
  expect(await signIn.code()).toBe(0);
  expect(signIn.text).not.toContain("Data password");

  const folder = testInfo.outputPath("dataset");
  mkdirSync(folder, { recursive: true });
  const ct = ctSeries(REAL_NAME, {
    slices: 4,
    size: 32,
    description: "CHEST CT",
    patientId: REAL_ID,
    studyUid: newUid(),
    studyDate: "20240301",
  });
  for (const [i, bytes] of ct.files.entries()) writeFileSync(join(folder, `${i}.dcm`), bytes);
  const mapping = testInfo.outputPath("mapping.csv");
  const args = ["upload", folder, "--project", project.id, "--mapping", mapping, "--batch", "2"];
  // Stopped half way and run again: what it kept is sealed under the identity the server holds.
  const first = new Ygg([...args, "--assign", "SRV-"], configDir, {
    YGG_CLI_INTERRUPT_AFTER_BATCHES: "1",
  });
  expect(await first.code(), first.text).toBe(130);
  const second = new Ygg(args, configDir);
  expect(await second.code(), second.text).toBe(0);
  expect(second.text).toContain("Continuing the earlier upload of this folder");
  expect(second.text).toContain("CHEST CT: 4 of 4 files stored");
});
