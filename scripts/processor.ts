import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  type BoundContext,
  deriveObjectKey,
  type EpochKey,
  epochSecret,
  openBoundObject,
  openKey,
  ready,
  statementHash,
  verifyOutput,
} from "@yggdrasil/crypto";
import { fromBase64, ok, type Schemas } from "./seed/client.ts";
import { createJob, type Descriptor, registerProcessor } from "./seed/processors.ts";
import { ADA, Project, person, readUsers, SLUG, startServers, waitForApi } from "./seed/project.ts";

const API_PORT = 8191;
const API_URL = `http://127.0.0.1:${API_PORT}`;
const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const decoder = new TextDecoder();

function fail(message: string): never {
  console.error(`processor: ${message}`);
  process.exit(2);
}

async function seedProject(): Promise<Project> {
  const ada = await person(API_URL, ADA, readUsers(), { create: false });
  const listed = ok(await ada.session.api.GET("/v1/projects"), "listing projects");
  const id = listed.find((p) => p.slug === SLUG)?.id;
  if (!id) fail(`no ${SLUG} project: run \`make seed\` first`);
  const project = new Project(id, ada);
  await project.replay();
  return project;
}

// --- register --------------------------------------------------------------------------------

async function register(values: Record<string, string | string[] | boolean | undefined>) {
  const descriptorFile = String(values.descriptor ?? fail("--descriptor is required"));
  const keysFile = String(values.keys ?? fail("--keys is required"));
  const keys = JSON.parse(readFileSync(keysFile, "utf8")) as { x25519: string; ed25519: string };
  const project = await seedProject();
  const registered = await registerProcessor(project, {
    bytes: readFileSync(descriptorFile),
    keys,
    ...(values.entry !== undefined && { entry: String(values.entry) }),
    ...(values.access !== undefined && { access: String(values.access) as Descriptor["access"] }),
    ...(values.modality !== undefined && { modality: String(values.modality) }),
    ...(values.labels !== undefined && {
      labels: String(values.labels).split(",").filter(Boolean),
    }),
    ...(values.task !== undefined && { task: String(values.task) }),
  });
  if (values["token-out"]) {
    writeFileSync(String(values["token-out"]), `${registered.token}\n`, { mode: 0o600 });
  }
  console.log(
    JSON.stringify(
      {
        project: project.id,
        processor: registered.processor,
        root: toHex(project.log.root),
        entry: registered.entry,
        manifestVersion: registered.manifestVersion,
        tasks: registered.tasks,
        ...(values["token-out"] ? {} : { token: registered.token }),
      },
      null,
      2,
    ),
  );
}

// --- series ----------------------------------------------------------------------------------

/** A series row's metadata (YGG1 1.1: bound to its study and its revision). */
async function rowMeta(
  project: Project,
  keys: Map<number, EpochKey>,
  row: Schemas["SeriesOut"],
): Promise<Record<string, unknown>> {
  const meta = row.encMeta;
  const key = keys.get(meta.epoch);
  if (!key) throw new Error(`no key of epoch ${meta.epoch}`);
  const objectKey = deriveObjectKey(await epochSecret(project.id, key), row.id);
  const context = {
    type: "entity-meta",
    projectId: project.id,
    kind: "series",
    parentId: row.studyId,
  } as const;
  const plaintext = openBoundObject(objectKey, fromBase64(meta.enc), {
    context,
    objectId: row.id,
    revision: meta.revision,
  });
  return JSON.parse(decoder.decode(plaintext)) as Record<string, unknown>;
}

async function series(): Promise<void> {
  const project = await seedProject();
  const keys = await project.epochKeys();
  const page = ok(
    await project.admin.session.api.GET("/v1/projects/{project_id}/series", {
      params: { path: { project_id: project.id }, query: { limit: 500 } },
    }),
    "listing series",
  );
  for (const row of page.items) {
    const meta = await rowMeta(project, keys, row);
    console.log(
      `${row.id}  ${row.modality.padEnd(6)} ${String(row.assetCount).padStart(4)} assets  ${meta.description ?? ""}`,
    );
  }
}

// --- job -------------------------------------------------------------------------------------

async function job(values: Record<string, string | string[] | boolean | undefined>) {
  const processorId = String(values.processor ?? fail("--processor is required"));
  const targets = (values.series as string[] | undefined) ?? fail("--series is required");
  const project = await seedProject();
  const created = await createJob(project, processorId, targets, String(values.parameters ?? "{}"));
  console.log(JSON.stringify({ job: created.id, status: created.status }));
}

// --- status ----------------------------------------------------------------------------------

async function status(values: Record<string, string | string[] | boolean | undefined>) {
  const jobId = String(values.job ?? fail("--job is required"));
  const project = await seedProject();
  const { api } = project.admin.session;
  const keys = await project.epochKeys();
  const state = await project.replay();
  if (!state) throw new Error("the project log is empty");
  const params = { path: { project_id: project.id, job_id: jobId } };
  const detail = ok(await api.GET("/v1/projects/{project_id}/jobs/{job_id}", { params }), "job");
  /** A processor's output, as members' clients read it: signed (YGG1 1.1 §6.2) and bound. */
  // The hash of the job's statement, which its processor's version 2 signatures bind (YGG1 1.3).
  const jobStatement = detail.statement
    ? statementHash(fromBase64(detail.statement.statement))
    : null;
  const opened = async (
    objectId: string,
    sealed: {
      epoch: number;
      sealedKey?: string | null;
      signature?: string | null;
      statementHash?: string | null;
    },
    ciphertext: string,
    context: BoundContext,
    revision = 0,
  ) => {
    const key = keys.get(sealed.epoch);
    if (!key || !sealed.sealedKey) throw new Error(`cannot open ${objectId}`);
    if (!sealed.signature) throw new Error(`${objectId} is not signed by its processor`);
    const sealedKey = fromBase64(sealed.sealedKey);
    const content = fromBase64(ciphertext);
    const type = context.type as "annotation-payload" | "job-log";
    const output = {
      processorId: detail.processor,
      type,
      objectId,
      revision,
      epoch: sealed.epoch,
      sealedKey,
      content,
      statementHash: sealed.statementHash ? fromBase64(sealed.statementHash) : jobStatement,
    };
    try {
      verifyOutput(state, output, fromBase64(sealed.signature));
    } catch (error) {
      // A log line's hash comes from the job: version 1 for a job refused before it verified.
      if (type !== "job-log" || !output.statementHash) throw error;
      verifyOutput(state, { ...output, statementHash: null }, fromBase64(sealed.signature));
    }
    const objectKey = await openKey(key.privateKey, sealedKey, {
      purpose: "object-key",
      subjectId: objectId,
      epoch: sealed.epoch,
    });
    const plaintext = openBoundObject(objectKey, content, { context, objectId, revision });
    return JSON.parse(decoder.decode(plaintext)) as Record<string, unknown>;
  };
  const log: BoundContext = { type: "job-log", projectId: project.id, jobId };
  console.log(`job ${jobId}: ${detail.status}`);
  const logs = ok(
    await api.GET("/v1/projects/{project_id}/jobs/{job_id}/logs", { params }),
    "job logs",
  );
  for (const line of logs.items) {
    const entry = await opened(line.id, line.content, line.content.ciphertext, log);
    console.log(`  ${line.time} ${entry.level}: ${entry.message}`);
  }
  if (detail.error) {
    const entry = await opened(
      detail.error.id,
      detail.error.content,
      detail.error.content.ciphertext,
      log,
    );
    console.log(`  failed: ${entry.message}`);
  }
  for (const output of detail.outputs) {
    const found = await api.GET("/v1/projects/{project_id}/annotations/{annotation_id}", {
      params: { path: { project_id: project.id, annotation_id: output } },
    });
    if (!found.data) continue;
    const annotation = found.data;
    const payload = await opened(
      annotation.id,
      annotation.payload,
      annotation.payload.enc,
      {
        type: "annotation-payload",
        projectId: project.id,
        targetKind: annotation.target.kind,
        targetId: annotation.target.id,
        task: annotation.task,
      },
      annotation.revision,
    );
    console.log(
      `  result ${annotation.id} (${annotation.task}, ${annotation.status}) on ${annotation.target.kind} ${annotation.target.id}: ${JSON.stringify(payload.body)}`,
    );
  }
}

// --- Main ------------------------------------------------------------------------------------

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    descriptor: { type: "string" },
    keys: { type: "string" },
    entry: { type: "string" },
    access: { type: "string" },
    modality: { type: "string" },
    labels: { type: "string" },
    task: { type: "string" },
    "token-out": { type: "string" },
    processor: { type: "string" },
    series: { type: "string", multiple: true },
    parameters: { type: "string" },
    job: { type: "string" },
  },
});
const commands: Record<string, () => Promise<void>> = {
  register: () => register(values),
  series,
  job: () => job(values),
  status: () => status(values),
};
const command = commands[positionals[0] ?? ""];
if (!command)
  fail("usage: processor.ts register|series|job|status [options] (see the file header)");

await ready();
const servers = startServers(API_PORT);
try {
  await waitForApi(API_URL);
  await command();
} finally {
  for (const server of servers) server.kill("SIGTERM");
}
