import { segmentationTypes } from "@yggdrasil/annotation-segmentation";
import { readLabelmap, writeLabelmap } from "@yggdrasil/cornerstone/labelmap";
import { uuidv7 } from "@yggdrasil/crypto";
import { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Task, VolumeGeometry } from "@yggdrasil/specs";
import { describe, expect, it, vi } from "vitest";
import { type LabelmapIo, LabelmapStore, labelmapTasks, VOXEL_SELECTOR } from "./labelmaps.ts";
import { AnnotationSession, type Backend, slotKey } from "./session.ts";
import { slotsOf } from "./tasks.ts";

const registry = new PluginRegistry();
for (const type of segmentationTypes) registry.registerAnnotationType(type);

const tasks: Task[] = [
  {
    id: "tumour",
    name: "Tumour",
    type: "ygg.segmentation.labelmap@1",
    level: "series",
    modality: "ct",
    required: true,
    config: {
      labels: [
        { id: "core", name: "Core", color: "#E5484D" },
        { id: "edema", name: "Edema", color: "#0091FF" },
      ],
    },
  },
];
const manifest = { manifestVersion: 1, modalities: [], tasks } as never;
const seriesId = uuidv7();
const key = slotKey("tumour", seriesId);
const geometry: VolumeGeometry = {
  dimensions: [4, 3, 2],
  spacing: [1, 1, 2],
  origin: [0, 0, 0],
  direction: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
};

/** Drafts on "the device", shared by the stores of one test (a reload makes a new store). */
type Drafts = Map<string, { assetId: string; plaintext: Uint8Array }>;

async function setUp(drafts: Drafts = new Map(), { load = true, saveMs = 0 } = {}) {
  const stamp = () => new Date().toISOString();
  const backend = {
    create: vi.fn<Backend["create"]>(async (_info, id, body, status) => ({
      id,
      revision: 1,
      status,
      body,
      updatedAt: stamp(),
    })),
    revise: vi.fn<Backend["revise"]>(async (_info, server, body, status) => ({
      ...server,
      revision: server.revision + 1,
      status,
      body,
      updatedAt: stamp(),
    })),
    submit: vi.fn<Backend["submit"]>(async (server) => ({ ...server, status: "submitted" })),
    remove: vi.fn<Backend["remove"]>(async () => {}),
    fetchMine: vi.fn<Backend["fetchMine"]>(async () => null),
    saveLocal: vi.fn<Backend["saveLocal"]>(async () => {}),
    deleteLocal: vi.fn<Backend["deleteLocal"]>(async () => {}),
  } satisfies Backend;
  const session = new AnnotationSession(backend);
  const section = {
    level: "series" as const,
    target: { kind: "series" as const, id: seriesId },
    tasks,
  };
  const slots = () =>
    slotsOf(
      manifest,
      [section],
      () => false,
      () => VOXEL_SELECTOR,
    );
  if (load) session.load(slots(), new Map(), []);
  const assets = new Map<string, Uint8Array>();
  const io = {
    parse: readLabelmap,
    read: vi.fn<LabelmapIo["read"]>(async (id) => {
      const bytes = assets.get(id);
      if (!bytes) throw new Error(`no asset ${id}`);
      return bytes;
    }),
    write: vi.fn<LabelmapIo["write"]>(async (_series, id, plaintext) => {
      assets.set(id, plaintext);
      return id;
    }),
    saveDraft: vi.fn<LabelmapIo["saveDraft"]>(async (annotationId, assetId, plaintext) => {
      drafts.set(annotationId, { assetId, plaintext });
    }),
    loadDrafts: vi.fn<LabelmapIo["loadDrafts"]>(async () =>
      [...drafts].map(([annotationId, { assetId, plaintext }]) => ({
        annotationId,
        assetId,
        plaintext,
      })),
    ),
    deleteDraft: vi.fn<LabelmapIo["deleteDraft"]>(async (annotationId, assetId) => {
      if (assetId === undefined || drafts.get(annotationId)?.assetId === assetId) {
        drafts.delete(annotationId);
      }
    }),
  } satisfies LabelmapIo;
  const store = new LabelmapStore(io, session, { saveMs, draftMs: 0 });
  store.tasks = labelmapTasks(manifest, registry);
  await store.ready;
  const entry = store.tasks.get("tumour");
  if (!entry) throw new Error("no labelmap task");
  return { backend, session, io, store, entry, assets, slots };
}

describe("LabelmapStore", () => {
  it("saves strokes as a derived NIfTI asset, then as the slot's body", async () => {
    const { backend, session, io, store, entry, assets } = await setUp();
    expect(session.get(key)?.info.selector).toEqual(VOXEL_SELECTOR);
    store.create(key, seriesId, entry, geometry);
    const labelmap = store.labelmap(key);
    if (!labelmap) throw new Error("no working copy");
    labelmap.voxels[5] = 2;
    labelmap.voxels[23] = 2;
    store.edited(key);
    expect(store.state(key)).toMatchObject({ dirty: true, saving: false, error: undefined });
    await store.save(key);
    expect(store.state(key)?.dirty).toBe(false);
    expect(io.write).toHaveBeenCalledTimes(1);
    const [[series, , plaintext] = []] = io.write.mock.calls;
    expect(series).toBe(seriesId);
    const saved = await readLabelmap(plaintext as Uint8Array, geometry);
    expect([...saved.voxels]).toEqual([...labelmap.voxels]);
    const body = session.get(key)?.value as { mask: { asset: string }; segments: unknown };
    expect(assets.has(body.mask.asset)).toBe(true);
    expect(body.segments).toEqual([{ value: 2, label: "edema" }]);
    await session.flush();
    expect(backend.create).toHaveBeenCalledTimes(1);
    expect(backend.create.mock.calls[0]?.[4]).toBeUndefined();
    // Nothing new to save: no second asset.
    await store.flush();
    expect(io.write).toHaveBeenCalledTimes(1);
  });

  it("starts from a proposal: its values mapped to the task's labels, derived from it", async () => {
    const { backend, session, store, entry, assets } = await setUp();
    const voxels = new Uint8Array(24);
    voxels[3] = 9;
    voxels[4] = 7;
    const mask = uuidv7();
    assets.set(mask, await writeLabelmap({ geometry, voxels }));
    const proposal = uuidv7();
    const opened = {
      row: { id: proposal } as never,
      body: {
        mask: { asset: mask, encoding: "nifti+gzip" },
        segments: [
          { value: 7, label: "core" },
          { value: 9, label: "edema" },
        ],
      },
    };
    await store.start(key, seriesId, entry, opened, geometry);
    const copy = store.labelmap(key);
    expect(copy && [copy.voxels[3], copy.voxels[4]]).toEqual([2, 1]);
    expect(session.get(key)?.derivedFrom).toEqual([proposal]);
    await session.flush();
    expect(backend.create.mock.calls[0]?.[4]).toEqual([proposal]);
    expect((session.get(key)?.value as { segments: unknown } | undefined)?.segments).toEqual([
      { value: 1, label: "core" },
      { value: 2, label: "edema" },
    ]);
  });

  it("loads the saved mask of a slot as the reader's working copy", async () => {
    const { session, store, entry, assets } = await setUp();
    const voxels = new Uint8Array(24);
    voxels[0] = 1;
    const mask = uuidv7();
    assets.set(mask, await writeLabelmap({ geometry, voxels }));
    session.change(key, {
      mask: { asset: mask, encoding: "nifti+gzip" },
      segments: [{ value: 1, label: "core" }],
    });
    const state = session.get(key);
    if (!state) throw new Error("no slot");
    expect(store.workingFor(key, state, entry, geometry)).toBeNull();
    await vi.waitFor(() => {
      const copy = store.workingFor(key, state, entry, geometry);
      expect(copy && "voxels" in copy && copy.voxels[0]).toBe(1);
    });
    // A mask that is not on the series' geometry is refused.
    const other = uuidv7();
    assets.set(
      other,
      await writeLabelmap({ geometry: { ...geometry, dimensions: [3, 4, 2] }, voxels }),
    );
    const refused = store.mask(other, seriesId, geometry);
    expect(refused).toBeUndefined();
    await vi.waitFor(() =>
      expect(store.mask(other, seriesId, geometry)).toEqual({ error: "geometry" }),
    );
    store.clear();
    expect(store.labelmap(key)).toBeUndefined();
  });

  /** Paints voxel `index` of slot `key`'s working copy with `value` (a stroke). */
  function paint(store: LabelmapStore, index: number, value = 1): void {
    const labelmap = store.labelmap(key);
    if (!labelmap) throw new Error("no working copy");
    labelmap.voxels[index] = value;
    store.edited(key);
  }

  it("keeps strokes on the device; a new store restores them, saves them, then drops the draft", async () => {
    const drafts: Drafts = new Map();
    // The tab goes away before the upload.
    const first = await setUp(drafts, { saveMs: 60_000 });
    first.store.create(key, seriesId, first.entry, geometry);
    paint(first.store, 7, 2);
    expect(await first.store.keepLocal()).toBe(true);
    expect(first.store.state(key)).toMatchObject({ dirty: true, local: true });
    expect(drafts.size).toBe(1);
    first.store.clear();

    // After a reload (or a Lock): a new session and store over the same device.
    const { session, io, store, entry, assets } = await setUp(drafts);
    const state = session.get(key);
    if (!state) throw new Error("no slot");
    expect(store.workingFor(key, state, entry, geometry)).toBeNull();
    // No empty copy replaces the draft meanwhile.
    store.create(key, seriesId, entry, geometry);
    await vi.waitFor(() => expect(store.labelmap(key)?.voxels[7]).toBe(2));
    await vi.waitFor(() => expect(io.write).toHaveBeenCalledTimes(1));
    const [[, uploaded] = []] = io.write.mock.calls;
    // A new asset ID: the draft's may have been half uploaded by the first tab.
    expect(uploaded).not.toBe([...drafts.values()][0]?.assetId);
    await vi.waitFor(() => expect(session.get(key)?.value).toBeDefined());
    const body = session.get(key)?.value as { mask: { asset: string } };
    expect(body.mask.asset).toBe(uploaded);
    const saved = await readLabelmap(assets.get(uploaded as string) as Uint8Array, geometry);
    expect(saved.voxels[7]).toBe(2);
    expect(drafts.size).toBe(1);
    await session.flush();
    // The server holds a revision naming the upload: the draft is done with.
    await vi.waitFor(() => expect(drafts.size).toBe(0));
  });

  it("drops a draft whose upload the slot already names", async () => {
    const drafts: Drafts = new Map();
    const first = await setUp(drafts);
    first.store.create(key, seriesId, first.entry, geometry);
    paint(first.store, 3);
    await first.store.keepLocal();
    const [draft] = [...drafts.values()];
    // The upload went through and the slot names it (the session kept that on the device).
    first.assets.set(draft?.assetId ?? "", new Uint8Array());
    const { session, store, entry } = await setUp(drafts);
    session.change(key, {
      mask: { asset: draft?.assetId, encoding: "nifti+gzip" },
      segments: [{ value: 1, label: "core" }],
    });
    const state = session.get(key);
    if (!state) throw new Error("no slot");
    store.workingFor(key, state, entry, geometry);
    await vi.waitFor(() => expect(drafts.size).toBe(0));
  });

  it("a draft painted on another mask than the slot's now is a conflict the reader settles", async () => {
    const drafts: Drafts = new Map();
    const first = await setUp(drafts, { saveMs: 60_000 });
    first.store.create(key, seriesId, first.entry, geometry);
    paint(first.store, 6);
    await first.store.keepLocal();
    // Another device saved a mask meanwhile.
    const { session, io, store, entry, assets } = await setUp(drafts);
    const theirs = uuidv7();
    assets.set(theirs, await writeLabelmap({ geometry, voxels: new Uint8Array(24) }));
    session.change(key, {
      mask: { asset: theirs, encoding: "nifti+gzip" },
      segments: [{ value: 1, label: "core" }],
    });
    await session.flush();
    const state = session.get(key);
    if (!state) throw new Error("no slot");
    store.workingFor(key, state, entry, geometry);
    await vi.waitFor(() => expect(session.get(key)?.conflict?.reason).toBe("changed"));
    expect(store.labelmap(key)?.voxels[6]).toBe(1);
    expect(io.write).not.toHaveBeenCalled();
    // "Use the saved one": the strokes and their draft go.
    store.discard(key);
    session.resolve(key, "theirs");
    await vi.waitFor(() => expect(drafts.size).toBe(0));
    expect(store.labelmap(key)).toBeUndefined();
    expect(io.write).not.toHaveBeenCalled();
  });

  it("a conflict during an upload leaves the newer mask unsaved, and Keep mine saves it", async () => {
    const { session, io, store, entry } = await setUp();
    let finish: (id: string) => void = () => {};
    io.write.mockImplementationOnce(
      (_series, id) => new Promise<string>((resolve) => (finish = () => resolve(id))),
    );
    store.create(key, seriesId, entry, geometry);
    paint(store, 1);
    const saving = store.save(key);
    await vi.waitFor(() => expect(io.write).toHaveBeenCalledTimes(1));
    // Meanwhile another tab or device changed the annotation.
    session.conflict(key);
    finish("");
    await saving;
    expect(store.state(key)).toMatchObject({ dirty: true, error: "not-editable" });
    expect(session.get(key)?.value).toBeUndefined();
    expect(io.write).toHaveBeenCalledTimes(1);

    session.resolve(key, "mine");
    await vi.waitFor(() => expect(io.write).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(store.state(key)?.dirty).toBe(false));
    const [, [, second] = []] = io.write.mock.calls;
    const value = session.get(key)?.value as { mask: { asset: string } } | undefined;
    expect(value?.mask.asset).toBe(second);
  });

  it("a save made before its slot exists is retried when the slot appears", async () => {
    const { session, io, store, entry, slots } = await setUp(new Map(), { load: false });
    store.create(key, seriesId, entry, geometry);
    paint(store, 2);
    await store.save(key);
    expect(store.state(key)).toMatchObject({ dirty: true, error: "no-slot" });
    expect(io.write).not.toHaveBeenCalled();
    session.load(slots(), new Map(), []);
    await vi.waitFor(() => expect(io.write).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(session.get(key)?.value).toBeDefined());
    expect(store.state(key)).toMatchObject({ dirty: false, error: undefined });
  });

  it("says when the device keeps no drafts, and still uploads", async () => {
    const { session, io, store, entry } = await setUp(new Map(), { saveMs: 60_000 });
    io.saveDraft.mockRejectedValue(new DOMException("quota", "QuotaExceededError"));
    store.create(key, seriesId, entry, geometry);
    paint(store, 4);
    expect(await store.keepLocal()).toBe(false);
    expect(session.device.getSnapshot()).toBe(true);
    expect(store.state(key)).toMatchObject({ dirty: true, local: false });
    expect(store.unkept()).toBe(true);
    // The upload carries it.
    await store.flush();
    expect(io.write).toHaveBeenCalledTimes(1);
    expect(store.unkept()).toBe(false);
  });
});
