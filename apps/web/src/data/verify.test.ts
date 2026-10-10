// @vitest-environment node
import "fake-indexeddb/auto";
import { QueryClient } from "@tanstack/react-query";
import {
  type BoundContext,
  createProjectEpoch,
  deriveObjectKey,
  epochSecret,
  ready,
  sealBoundObject,
  uuidv7,
  wrapEpochKeyFor,
} from "@yggdrasil/crypto";
import type { ProcessorDescriptor } from "@yggdrasil/specs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { KeyService } from "../crypto/service.ts";
import { ProjectLog, person, sync, worker } from "../crypto/testing.ts";
import type { Resolved } from "../export/selection.ts";

// Review findings G2-M1, G2-M2, G2-M3 and G2-L2: readers take the IDs they asked for and the
// parents they listed under, never the server's answer, so a server that substitutes a row or
// files one under another parent is refused. The server here is a table of answers; the crypto
// is the real worker's.

const routes = new Map<string, unknown>();
vi.mock("../api/client.ts", async (original) => {
  const actual = await original<typeof import("../api/client.ts")>();
  const GET = async (path: string, init: { params: { path: object; query?: object } }) => {
    const ids = Object.entries(init.params.path)
      .filter(([name]) => name !== "project_id")
      .map(([, value]) => value);
    const query = Object.entries(init.params.query ?? {})
      .filter(([name]) => name.endsWith("Id"))
      .map(([name, value]) => `${name}=${value}`);
    const key = [path, ...ids, ...query].join(" ");
    const data = routes.get(key);
    if (data === undefined) throw new Error(`unexpected request: ${key}`);
    return { data, response: new Response(null, { status: 200 }) };
  };
  return { ...actual, api: { GET } };
});
let current: unknown;
vi.mock("../crypto/keys.ts", async (original) => ({
  ...(await original<typeof import("../crypto/keys.ts")>()),
  keyWorker: () => current,
}));
vi.mock("@yggdrasil/cornerstone", () => ({ purgeViewers: () => undefined }));

const { jobInputs } = await import("../processors/inputs.ts");
const { collectInputs } = await import("../export/inputs.ts");
const { seriesAssetsQuery } = await import("./assets.ts");
const { fetchAnnotation, fetchMine } = await import("../annotate/api.ts");
const { projectKeysQuery } = await import("../projects/data.ts");
const { SubstitutedRow } = await import("./verify.ts");

beforeAll(ready);

const encoder = new TextEncoder();
const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const P = "/v1/projects/{project_id}";
const page = (items: unknown[]) => ({ items, next: null });
const META: Record<string, object> = {
  patient: { pseudonym: "P-001" },
  asset: { format: "dicom", mediaType: "application/dicom" },
};

/** A project with two patients, each with a study, a CT series, an image and a member's mask. */
async function project() {
  const keys = worker();
  current = keys;
  await keys.startSetup(uuidv7());
  const bundle = await keys.finishSetup({ trustDevice: true, recovery: true });
  const log = await ProjectLog.create(person());
  await log.admit(bundle);
  const epoch = createProjectEpoch();
  await log.publishEpoch(epoch);
  await sync(keys, log);
  const key = await wrapEpochKeyFor(log.projectId, epoch, bundle.x25519);
  await keys.openWrap(log.projectId, { epoch: 1, key, chain: [] });
  const secret = await epochSecret(log.projectId, epoch);
  const projectId = log.projectId;
  const userId = uuidv7();

  /** A row as a member's upload writes it, bound to its true parent. */
  const row = (kind: string, parentId: string | null, extra: object = {}) => {
    const id = uuidv7();
    const context = { type: "entity-meta", projectId, kind, parentId } as BoundContext;
    const plaintext = encoder.encode(JSON.stringify({ kind, ...META[kind] }));
    const enc = sealBoundObject(deriveObjectKey(secret, id), plaintext, {
      context,
      objectId: id,
      revision: 0,
    });
    const encMeta = { enc: toBase64(enc), epoch: 1, keyMode: "derived", revision: 0 };
    return { id, encMeta, deletedAt: null, ...extra };
  };
  /** The caller's annotation of `task` on a series, bound to it, its body naming `mask`. */
  const annotation = (
    series: { id: string },
    patientId: string,
    mask: string | null,
    task = "finding@1",
  ) => {
    const id = uuidv7();
    const context = {
      type: "annotation-payload",
      projectId,
      targetKind: "series",
      targetId: series.id,
      task,
    } as BoundContext;
    const body = mask ? { mask } : { choice: "lesion" };
    const enc = sealBoundObject(
      deriveObjectKey(secret, id),
      encoder.encode(JSON.stringify({ body })),
      { context, objectId: id, revision: 1 },
    );
    return {
      id,
      revision: 1,
      task,
      type: "ygg.classification.single@1",
      status: "submitted",
      target: { kind: "series", id: series.id },
      patientId,
      seriesId: series.id,
      provenance: { actor: { kind: "user", id: userId }, method: "manual" },
      payload: { enc: toBase64(enc), epoch: 1, keyMode: "derived", sealedKey: null },
      assets: mask ? [mask] : [],
      deletedAt: null,
    };
  };
  const patient = () => {
    const p = row("patient", null);
    const study = row("study", p.id, { patientId: p.id });
    const series = row("series", study.id, { studyId: study.id, plugin: "ygg.volume@1" });
    const image = row("asset", series.id, {
      seriesId: series.id,
      state: "complete",
      role: "source",
      size: 10,
    });
    const mask = row("asset", series.id, {
      seriesId: series.id,
      state: "complete",
      role: "derived",
      size: 5,
    });
    return { patient: p, study, series, image, mask };
  };
  return { keys, projectId, userId, mine: patient(), other: patient(), annotation };
}

/** The server's honest answers for a patient's rows. */
function serve(p: Awaited<ReturnType<typeof project>>["mine"]) {
  routes.set(`${P}/patients/{patient_id} ${p.patient.id}`, p.patient);
  routes.set(`${P}/studies/{study_id} ${p.study.id}`, p.study);
  routes.set(`${P}/series/{series_id} ${p.series.id}`, p.series);
  routes.set(`${P}/assets/{asset_id} ${p.image.id}`, p.image);
  routes.set(`${P}/assets/{asset_id} ${p.mask.id}`, p.mask);
  routes.set(`${P}/studies patientId=${p.patient.id}`, page([p.study]));
  routes.set(`${P}/series studyId=${p.study.id}`, page([p.series]));
  routes.set(`${P}/assets seriesId=${p.series.id}`, page([p.image]));
}

const DESCRIPTOR = {
  id: "ygg.threshold",
  version: "1.0.0",
  name: "Threshold",
  inputs: {
    level: "patient",
    modalities: ["ygg.volume@1"],
    annotations: [{ type: "ygg.classification.single@1", status: ["submitted"] }],
  },
  outputs: [],
  triggers: ["manual"],
  access: "per-job",
} as unknown as ProcessorDescriptor;

describe("per-job scope (G2-M1)", () => {
  it("refuses a target the server substituted", async () => {
    const { keys, projectId, mine, other } = await project();
    routes.clear();
    serve(mine);
    serve(other);
    // Asked for this patient, the server answers with the other one.
    routes.set(`${P}/patients/{patient_id} ${mine.patient.id}`, other.patient);
    const target = { kind: "patient", id: mine.patient.id } as const;
    const scope = await jobInputs(projectId, DESCRIPTOR, [target], keys);
    expect(scope.inputs).toEqual([]);
    expect(scope.leftOut).toEqual([
      { kind: "patient", id: mine.patient.id, reason: "substituted-row" },
    ]);
  });

  it("grants a derived asset under the ID the payload names, inside the target only", async () => {
    const { keys, projectId, mine, other, annotation } = await project();
    routes.clear();
    serve(mine);
    serve(other);
    const finding = annotation(mine.series, mine.patient.id, mine.mask.id);
    routes.set(`${P}/annotations patientId=${mine.patient.id}`, page([finding]));
    const target = { kind: "patient", id: mine.patient.id } as const;

    const honest = await jobInputs(projectId, DESCRIPTOR, [target], keys);
    expect(honest.inputs.map((ref) => ref.id)).toContain(mine.mask.id);

    // Asked for the mask, the server answers with the other patient's image.
    routes.set(`${P}/assets/{asset_id} ${mine.mask.id}`, other.image);
    const substituted = await jobInputs(projectId, DESCRIPTOR, [target], keys);
    const granted = substituted.inputs.map((ref) => ref.id);
    expect(granted).not.toContain(other.image.id);
    expect(granted).not.toContain(mine.mask.id);
    expect(substituted.leftOut).toContainEqual({
      kind: "asset",
      id: mine.mask.id,
      reason: "substituted-row",
    });

    // A payload of this patient naming the other patient's mask: it lies outside the target.
    const naming = annotation(mine.series, mine.patient.id, other.mask.id);
    routes.set(`${P}/annotations patientId=${mine.patient.id}`, page([naming]));
    const foreign = await jobInputs(projectId, DESCRIPTOR, [target], keys);
    expect(foreign.inputs.map((ref) => ref.id)).not.toContain(other.mask.id);
    expect(foreign.leftOut).toContainEqual({
      kind: "asset",
      id: other.mask.id,
      reason: "outside-target",
    });
  });
});

describe("export scope (G2-M2)", () => {
  it("takes a derived asset under the ID the payload names, from the export's series only", async () => {
    const { keys, projectId, mine, other, annotation } = await project();
    routes.clear();
    serve(mine);
    serve(other);
    routes.set(`${P}/patients`, page([mine.patient, other.patient]));
    routes.set(`${P}/studies`, page([mine.study, other.study]));
    routes.set(`${P}/series`, page([mine.series, other.series]));
    const resolved = {
      patients: [{ id: mine.patient.id }],
      studies: [{ id: mine.study.id, patientId: mine.patient.id }],
      series: [{ id: mine.series.id, studyId: mine.study.id }],
    } as unknown as Resolved;
    const choice = { tasks: [{ task: "finding", labels: null }], statuses: null };
    const run = (rows: unknown[]) =>
      collectInputs(projectId, resolved, choice, {
        worker: keys as unknown as Pick<KeyService, "openRows" | "openAnnotations">,
        listed: async () => rows as never,
      });
    const finding = annotation(mine.series, mine.patient.id, mine.mask.id);

    const honest = await run([finding]);
    expect(honest.inputs.map((input) => input.ref.id)).toContain(mine.mask.id);
    expect(honest.bytes).toBe(15);

    routes.set(`${P}/assets/{asset_id} ${mine.mask.id}`, other.image);
    const substituted = await run([finding]);
    const taken = substituted.inputs.map((input) => input.ref.id);
    expect(taken).not.toContain(other.image.id);
    expect(taken).not.toContain(mine.mask.id);
    expect(substituted.leftOut).toContainEqual({
      kind: "asset",
      id: mine.mask.id,
      reason: "substituted-row",
    });

    const naming = annotation(mine.series, mine.patient.id, other.mask.id);
    const foreign = await run([naming]);
    expect(foreign.inputs.map((input) => input.ref.id)).not.toContain(other.mask.id);
    expect(foreign.leftOut).toContainEqual({
      kind: "asset",
      id: other.mask.id,
      reason: "outside-selection",
    });
  });
});

describe("series viewer (G2-M3)", () => {
  it("shows only assets sealed under the series asked for", async () => {
    const { projectId, mine, other } = await project();
    routes.clear();
    // The other patient's image listed as this series', once with its own column and once with
    // the column rewritten to match.
    const moved = { ...other.image, seriesId: mine.series.id };
    routes.set(`${P}/assets seriesId=${mine.series.id}`, page([mine.image, other.image]));
    const client = new QueryClient();
    client.setQueryData(projectKeysQuery(projectId).queryKey, {} as never);
    const listed = await client.fetchQuery(seriesAssetsQuery(projectId, mine.series.id));
    expect(listed.assets.map((asset) => asset.row.id)).toEqual([mine.image.id]);
    expect(listed.unreadable).toEqual([]);

    routes.set(`${P}/assets seriesId=${mine.series.id}`, page([mine.image, moved]));
    client.removeQueries({ queryKey: seriesAssetsQuery(projectId, mine.series.id).queryKey });
    const result = await client.fetchQuery(seriesAssetsQuery(projectId, mine.series.id));
    expect(result.assets.map((asset) => asset.row.id)).toEqual([mine.image.id]);
    expect(result.unreadable).toEqual([{ row: moved, error: "authentication-failed" }]);
  });
});

describe("my annotation (G2-L2)", () => {
  it("loads only the caller's annotation of this task on this target", async () => {
    const { projectId, userId, mine, annotation } = await project();
    routes.clear();
    const target = { kind: "series", id: mine.series.id } as const;
    const here = annotation(mine.series, mine.patient.id, null);
    const elsewhere = annotation(mine.study, mine.patient.id, null);
    const otherTask = annotation(mine.series, mine.patient.id, null, "notes@1");
    const listing = `${P}/annotations targetId=${mine.series.id}`;

    routes.set(listing, page([elsewhere, otherTask]));
    expect(await fetchMine(projectId, userId, "finding", target)).toBeNull();

    routes.set(listing, page([elsewhere, otherTask, here]));
    const found = await fetchMine(projectId, userId, "finding", target);
    expect(found?.row.id).toBe(here.id);
    expect(found?.body).toEqual({ choice: "lesion" });

    // One annotation asked for, another answered.
    routes.set(`${P}/annotations/{annotation_id} ${here.id}`, elsewhere);
    await expect(fetchAnnotation(projectId, here.id)).rejects.toBeInstanceOf(SubstitutedRow);
  });
});
