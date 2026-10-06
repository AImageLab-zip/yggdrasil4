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

function setUp() {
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
  session.load(
    slotsOf(
      manifest,
      [section],
      () => false,
      () => VOXEL_SELECTOR,
    ),
    new Map(),
    [],
  );
  const assets = new Map<string, Uint8Array>();
  const io = {
    parse: readLabelmap,
    read: vi.fn<LabelmapIo["read"]>(async (id) => {
      const bytes = assets.get(id);
      if (!bytes) throw new Error(`no asset ${id}`);
      return bytes;
    }),
    write: vi.fn<LabelmapIo["write"]>(async (_series, plaintext) => {
      const id = uuidv7();
      assets.set(id, plaintext);
      return id;
    }),
  } satisfies LabelmapIo;
  const store = new LabelmapStore(io, session, 0);
  store.tasks = labelmapTasks(manifest, registry);
  const entry = store.tasks.get("tumour");
  if (!entry) throw new Error("no labelmap task");
  return { backend, session, io, store, entry, assets };
}

describe("LabelmapStore", () => {
  it("saves strokes as a derived NIfTI asset, then as the slot's body", async () => {
    const { backend, session, io, store, entry, assets } = setUp();
    expect(session.get(key)?.info.selector).toEqual(VOXEL_SELECTOR);
    store.create(key, seriesId, entry, geometry);
    const labelmap = store.labelmap(key);
    if (!labelmap) throw new Error("no working copy");
    labelmap.voxels[5] = 2;
    labelmap.voxels[23] = 2;
    store.edited(key);
    expect(store.state(key)).toEqual({ dirty: true, saving: false, error: undefined });
    await store.save(key);
    expect(store.state(key)?.dirty).toBe(false);
    expect(io.write).toHaveBeenCalledTimes(1);
    const [[series, plaintext] = []] = io.write.mock.calls;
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
    const { backend, session, store, entry, assets } = setUp();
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
    const { session, store, entry, assets } = setUp();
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
    await vi.waitFor(() => expect(store.version).toBeGreaterThan(0));
    const copy = store.workingFor(key, state, entry, geometry);
    expect(copy && "voxels" in copy && copy.voxels[0]).toBe(1);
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
});
