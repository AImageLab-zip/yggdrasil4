/**
 * `node scripts/processor.ts`: register and run processors on the `seed-demo` project from the
 * command line, as its admin Ada's browser does from the processor UI. For
 * development and the SDK's manual tests only; it needs `make dev-up` and `make seed` first, and
 * runs its own API (port 8191) and job worker while it works.
 *
 *   register --descriptor <descriptor.json> --keys <public keys JSON> [--entry <id>]
 *            [--access per-job|full-project] [--modality ct] [--labels a,b] [--task <id>]
 *            [--token-out <file>]
 *       Adds the processor to the manifest (a new version, with a labelmap task per labelmap
 *       output unless one exists), signs its registration and prints its ID, its token and the
 *       project's root (the processor's trust anchor, `--root` / `YGG_PROCESSOR_ROOT`). An
 *       interactive processor (smart segment) gets trigger `interactive`, and its labelmap and
 *       polygon outputs are bound as a tool to the first series-level task of their type on the
 *       modality (`--task` names one), a new labelmap task only when there is none.
 *   series
 *       Lists the series with their modality, description and asset count.
 *   job --processor <id> --series <id> [--series <id>…] [--parameters <JSON>]
 *       A manual run: grants the processor each input's key and its parameters.
 *   status --job <id>
 *       The job's status, decrypted log lines, failure details and results.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  type BoundContext,
  deriveObjectKey,
  type EpochKey,
  epochSecret,
  grantsDigest,
  openBoundObject,
  openKey,
  ready,
  sealBoundObject,
  sealKey,
  signJobStatement,
  statementHash,
  statementParameters,
  uuidv7,
  verifyOutput,
  wrapEpochKeyForProcessor,
} from "@yggdrasil/crypto";
import { fromBase64, ok, type Schemas, toBase64 } from "./seed/client.ts";
import { ADA, Project, person, readUsers, SLUG, startServers, waitForApi } from "./seed/project.ts";

const API_PORT = 8191;
const API_URL = `http://127.0.0.1:${API_PORT}`;
/** Label colours for new tasks (spec §17 label palette order). */
const COLORS = ["#E5484D", "#30A46C", "#0091FF", "#FFB224", "#8E4EC6", "#12A594", "#D6409F"];

interface Descriptor {
  id: string;
  version: string;
  name: string;
  inputs: { level: string };
  outputs: { id: string; type: string; labels?: string[] }[];
  triggers: string[];
  access: "per-job" | "full-project";
}

interface Manifest {
  manifestVersion: number;
  tasks?: Record<string, unknown>[];
  processors?: Record<string, unknown>[];
  [key: string]: unknown;
}

const LABELMAP = "ygg.segmentation.labelmap@1";
const POLYGON = "ygg.geometry.polygon@1";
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

async function currentManifest(project: Project): Promise<Manifest> {
  const version = (await project.get()).manifestVersion;
  if (version === null) fail("the project has no manifest");
  const stored = ok(
    await project.admin.session.api.GET("/v1/projects/{project_id}/manifests/{version}", {
      params: { path: { project_id: project.id, version } },
    }),
    "reading the manifest",
  );
  return JSON.parse(stored.manifest) as Manifest;
}

// --- register --------------------------------------------------------------------------------

async function register(values: Record<string, string | string[] | boolean | undefined>) {
  const descriptorFile = String(values.descriptor ?? fail("--descriptor is required"));
  const keysFile = String(values.keys ?? fail("--keys is required"));
  const bytes = readFileSync(descriptorFile);
  const descriptor = JSON.parse(decoder.decode(bytes)) as Descriptor;
  const keys = JSON.parse(readFileSync(keysFile, "utf8")) as { x25519: string; ed25519: string };
  const entry = String(values.entry ?? descriptor.id.split(".").at(-1));
  const access = String(values.access ?? descriptor.access) as Descriptor["access"];
  const modality = String(values.modality ?? "ct");
  const extraLabels = values.labels ? String(values.labels).split(",").filter(Boolean) : [];

  const project = await seedProject();
  const { api } = project.admin.session;
  const params = { path: { project_id: project.id } };
  const manifest = await currentManifest(project);
  const tasks = manifest.tasks ?? [];
  const processors = manifest.processors ?? [];
  if (processors.some((p) => p.id === entry)) {
    fail(`the manifest already has a processor ${entry}; pass another --entry`);
  }
  const outputs = [];
  // An interactive processor is a tool of the annotators' own tasks: no task of its own.
  const interactive =
    !descriptor.triggers.includes("manual") && descriptor.triggers.includes("interactive");
  const toolTask = values.task === undefined ? undefined : String(values.task);
  for (const output of descriptor.outputs) {
    if (interactive && (output.type === LABELMAP || output.type === POLYGON)) {
      const existing = tasks.find(
        (t) =>
          t.type === output.type &&
          t.level === "series" &&
          t.modality === modality &&
          (toolTask === undefined || t.id === toolTask),
      );
      if (existing) {
        outputs.push({ output: output.id, task: String(existing.id) });
        continue;
      }
    }
    if (output.type !== LABELMAP) {
      console.error(`processor: output ${output.id} (${output.type}) is left unbound`);
      continue;
    }
    const task = `${entry}-${output.id}`;
    if (!tasks.some((t) => t.id === task)) {
      const labels = output.labels ?? extraLabels;
      if (labels.length === 0) fail(`output ${output.id} declares no labels: pass --labels`);
      tasks.push({
        id: task,
        name: `${descriptor.name}: ${output.id}`,
        type: LABELMAP,
        level: descriptor.inputs.level,
        modality,
        config: {
          labels: labels.map((id, i) => ({ id, name: id, color: COLORS[i % COLORS.length] })),
        },
      });
    }
    outputs.push({ output: output.id, task });
  }
  const entryBody: Record<string, unknown> = {
    id: entry,
    trigger: interactive ? "interactive" : "manual",
    access,
  };
  if (outputs.length > 0) entryBody.outputs = outputs;
  const version = manifest.manifestVersion + 1;
  const text = JSON.stringify(
    { ...manifest, manifestVersion: version, tasks, processors: [...processors, entryBody] },
    null,
    2,
  );
  ok(
    await api.POST("/v1/projects/{project_id}/manifests", {
      params,
      body: {
        manifest: text,
        record: project.sign({
          type: "manifest",
          version,
          sha256: createHash("sha256").update(text, "utf8").digest(),
        }),
      },
    }),
    "publishing the manifest",
  );
  await project.replay();

  const processorId = uuidv7();
  const x25519 = fromBase64(keys.x25519);
  const registered = ok(
    await api.POST("/v1/projects/{project_id}/processors", {
      params,
      body: {
        processor: entry,
        descriptor: descriptor as unknown as Schemas["RegistrationRequest"]["descriptor"],
        descriptorBytes: toBase64(bytes),
        publicKeys: keys,
        access,
        signed: project.sign({
          type: "processor",
          processorId,
          entryId: entry,
          descriptorSha256: createHash("sha256").update(bytes).digest(),
          x25519,
          ed25519: fromBase64(keys.ed25519),
          access,
        }),
      },
    }),
    "registering the processor",
  );
  if (access === "full-project") {
    await project.replay();
    const key = await project.epochKey();
    ok(
      await api.POST("/v1/projects/{project_id}/processors/{processor_id}/wrap", {
        params: { path: { project_id: project.id, processor_id: processorId } },
        body: {
          epoch: key.epoch,
          key: toBase64(await wrapEpochKeyForProcessor(project.id, key, x25519, project.log.root)),
        },
      }),
      "sharing the epoch key",
    );
  }
  if (values["token-out"]) {
    writeFileSync(String(values["token-out"]), `${registered.token}\n`, { mode: 0o600 });
  }
  console.log(
    JSON.stringify(
      {
        project: project.id,
        processor: processorId,
        root: toHex(project.log.root),
        entry,
        manifestVersion: version,
        tasks: outputs.map((o) => o.task),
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
  const parameters = new TextEncoder().encode(String(values.parameters ?? "{}"));
  const project = await seedProject();
  const { api } = project.admin.session;
  const registration = project.log.processors.get(processorId);
  if (!registration?.active) fail(`no active processor ${processorId} in the signed log`);
  const keys = await project.epochKeys();
  const grants: Schemas["KeyGrant"][] = [];
  const grant = async (objectId: string, epoch: number) => {
    const key = keys.get(epoch);
    if (!key) throw new Error(`no key of epoch ${epoch}`);
    const objectKey = deriveObjectKey(await epochSecret(project.id, key), objectId);
    const sealed = await sealKey(registration.x25519, objectKey, {
      purpose: "bound-object-key-grant",
      subjectId: objectId,
      epoch,
      root: project.log.root,
    });
    grants.push({ object: objectId, epoch, key: toBase64(sealed) });
  };
  for (const seriesId of targets) {
    const row = ok(
      await api.GET("/v1/projects/{project_id}/series/{series_id}", {
        params: { path: { project_id: project.id, series_id: seriesId } },
      }),
      `reading series ${seriesId}`,
    );
    if (registration.access === "per-job") await grant(row.id, row.encMeta.epoch);
    const assets = ok(
      await api.GET("/v1/projects/{project_id}/assets", {
        params: { path: { project_id: project.id }, query: { seriesId, limit: 500 } },
      }),
      "listing assets",
    );
    for (const asset of assets.items) {
      if (asset.state !== "complete" || asset.deletedAt !== null) continue;
      if (registration.access === "per-job") await grant(asset.id, asset.encMeta.epoch);
    }
  }
  const epoch = project.log.epoch;
  // The job's ID, chosen here: its parameters are bound to it (YGG1 1.2 §4.2).
  const jobId = uuidv7();
  const parametersId = uuidv7();
  const epochKey = keys.get(epoch);
  if (!epochKey) throw new Error(`no key of epoch ${epoch}`);
  // Derived like every member-written object, so members can check results' parametersHash.
  const parametersKey = deriveObjectKey(await epochSecret(project.id, epochKey), parametersId);
  const ciphertext = sealBoundObject(parametersKey, parameters, {
    context: { type: "bound-job-parameters", projectId: project.id, jobId },
    objectId: parametersId,
  });
  const jobTargets = targets.map((id) => ({ kind: "series" as const, id }));
  // The member's statement of the job (YGG1 1.3 §6.3): processors refuse a job without it.
  const statement = signJobStatement(project.admin.identity.ed25519.privateKey, {
    root: project.log.root,
    jobId,
    signer: project.admin.userId,
    processorId,
    targets: jobTargets,
    parameters: statementParameters({ id: parametersId, epoch, ciphertext }),
    grants:
      registration.access === "per-job"
        ? grantsDigest(
            grants.map((g) => ({ objectId: g.object, epoch: g.epoch, key: fromBase64(g.key) })),
          )
        : null,
  });
  const created = ok(
    await api.POST("/v1/projects/{project_id}/jobs", {
      params: { path: { project_id: project.id } },
      body: {
        id: jobId,
        processor: processorId,
        targets: jobTargets,
        ...(registration.access === "per-job" ? { grants } : {}),
        parameters: {
          id: parametersId,
          epoch,
          key: toBase64(
            await sealKey(registration.x25519, parametersKey, {
              purpose: "bound-object-key-grant",
              subjectId: parametersId,
              epoch,
              root: project.log.root,
            }),
          ),
          ciphertext: toBase64(ciphertext),
        },
        statement: {
          statement: toBase64(statement.statement),
          signature: toBase64(statement.signature),
        },
      },
    }),
    "creating the job",
  );
  console.log(JSON.stringify({ job: created.id, status: created.status, grants: grants.length }));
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
