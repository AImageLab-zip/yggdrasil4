/**
 * Processors on a seeded project, as its admin's browser registers and runs them: a manifest entry
 * (with a labelmap task per unbound labelmap output), the signed registration, and manual jobs
 * with their grants, parameters and the admin's statement. `scripts/processor.ts` (the command
 * line) and `scripts/seed.ts` (the open demo project's processor output) share them.
 */
import { createHash } from "node:crypto";
import {
  deriveObjectKey,
  epochSecret,
  grantsDigest,
  sealBoundObject,
  sealKey,
  signJobStatement,
  statementParameters,
  uuidv7,
  wrapEpochKeyForProcessor,
} from "@yggdrasil/crypto";
import { fromBase64, ok, type Schemas, toBase64 } from "./client.ts";
import type { Project } from "./project.ts";

/** Label colours for new tasks (spec §17 label palette order). */
const COLORS = ["#E5484D", "#30A46C", "#0091FF", "#FFB224", "#8E4EC6", "#12A594", "#D6409F"];
const LABELMAP = "ygg.segmentation.labelmap@1";
const POLYGON = "ygg.geometry.polygon@1";

export interface Descriptor {
  id: string;
  version: string;
  name: string;
  inputs: { level: string };
  outputs: { id: string; type: string; labels?: string[] }[];
  triggers: string[];
  access: "per-job" | "full-project";
}

export interface Manifest {
  manifestVersion: number;
  tasks?: Record<string, unknown>[];
  processors?: Record<string, unknown>[];
  [key: string]: unknown;
}

/** The project's current manifest, as published. */
export async function currentManifest(project: Project): Promise<Manifest> {
  const version = (await project.get()).manifestVersion;
  if (version === null) throw new Error("the project has no manifest");
  const stored = ok(
    await project.admin.session.api.GET("/v1/projects/{project_id}/manifests/{version}", {
      params: { path: { project_id: project.id, version } },
    }),
    "reading the manifest",
  );
  return JSON.parse(stored.manifest) as Manifest;
}

export interface Registration {
  readonly processor: string;
  readonly token: string;
  readonly entry: string;
  readonly manifestVersion: number;
  /** The tasks its outputs are bound to. */
  readonly tasks: readonly string[];
}

export interface RegisterOptions {
  /** The descriptor's exact bytes, which the record commits to. */
  readonly bytes: Uint8Array;
  /** Its public keys, base64 (`ygg-processor keygen`'s public half). */
  readonly keys: { readonly x25519: string; readonly ed25519: string };
  readonly entry?: string;
  readonly access?: Descriptor["access"];
  readonly modality?: string;
  /** Labels of a labelmap output that declares none. */
  readonly labels?: readonly string[];
  /** The task an interactive processor's outputs are bound to as a tool. */
  readonly task?: string;
  /** The manifest has the entry already (with its bindings): register against it as it is. */
  readonly existingEntry?: boolean;
}

/**
 * Adds the processor to the manifest (a new version) and signs its registration, as the admin's
 * browser does; a full-project processor gets the current epoch key.
 */
export async function registerProcessor(
  project: Project,
  options: RegisterOptions,
): Promise<Registration> {
  const { bytes, keys } = options;
  const descriptor = JSON.parse(new TextDecoder().decode(bytes)) as Descriptor;
  const entry = options.entry ?? descriptor.id.split(".").at(-1) ?? descriptor.id;
  const access = options.access ?? descriptor.access;
  const modality = options.modality ?? "ct";
  const extraLabels = options.labels ?? [];
  await project.replay();
  const { api } = project.admin.session;
  const params = { path: { project_id: project.id } };
  const manifest = await currentManifest(project);
  const tasks = manifest.tasks ?? [];
  const processors = manifest.processors ?? [];
  const listed = processors.find((p) => p.id === entry);
  if (listed && !options.existingEntry) {
    throw new Error(`the manifest already has a processor ${entry}; pass another --entry`);
  }
  if (!listed && options.existingEntry) throw new Error(`the manifest has no processor ${entry}`);
  let version = manifest.manifestVersion;
  let outputs: { output: string; task: string }[] = [];
  if (listed) {
    outputs = (listed.outputs as { output: string; task: string }[] | undefined) ?? [];
  } else {
    // An interactive processor is a tool of the annotators' own tasks: no task of its own.
    const interactive =
      !descriptor.triggers.includes("manual") && descriptor.triggers.includes("interactive");
    const toolTask = options.task;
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
        if (labels.length === 0)
          throw new Error(`output ${output.id} declares no labels: pass --labels`);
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
    version = manifest.manifestVersion + 1;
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
  }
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
        publicKeys: { x25519: keys.x25519, ed25519: keys.ed25519 },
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
  await project.replay();
  if (access === "full-project") {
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
  return {
    processor: processorId,
    token: registered.token,
    entry,
    manifestVersion: version,
    tasks: outputs.map((o) => o.task),
  };
}

/**
 * A manual job of registered processor `processorId` on `targets` (series IDs), as a member's
 * client creates it: each input's key granted (per-job access), the parameters sealed to the
 * processor and the admin's signed statement. Returns the job as created.
 */
export async function createJob(
  project: Project,
  processorId: string,
  targets: readonly string[],
  parametersText = "{}",
) {
  const parameters = new TextEncoder().encode(parametersText);
  await project.replay();
  const { api } = project.admin.session;
  const registration = project.log.processors.get(processorId);
  if (!registration?.active)
    throw new Error(`no active processor ${processorId} in the signed log`);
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
  return ok(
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
}
