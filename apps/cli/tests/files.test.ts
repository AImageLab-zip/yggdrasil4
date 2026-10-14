import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ready } from "@yggdrasil/crypto";
import { ctSeries } from "@yggdrasil/scripts/synthetic";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { listFiles } from "../src/files.ts";
import { IngestHost } from "../src/ingest.ts";

const folders: string[] = [];
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "ygg-cli-"));
  folders.push(dir);
  return dir;
}

beforeAll(ready);
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("listFiles", () => {
  it("lists files in order under the folder's name, without hidden files and links", async () => {
    const root = join(folder(), "dataset");
    mkdirSync(join(root, "b"), { recursive: true });
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, "b", "two.dcm"), "22");
    writeFileSync(join(root, "a.nii"), "1");
    writeFileSync(join(root, ".DS_Store"), "x");
    writeFileSync(join(root, ".git", "config"), "x");
    symlinkSync(join(root, "a.nii"), join(root, "link.nii"));
    const files = await listFiles(root);
    expect(files.map(({ path, file }) => [path, file.size])).toEqual([
      ["dataset/a.nii", 1],
      ["dataset/b/two.dcm", 2],
    ]);
  });

  it("reads a file's ranges as Blob.slice does", async () => {
    const root = folder();
    writeFileSync(join(root, "data.bin"), new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]));
    const [entry] = await listFiles(root);
    if (!entry) throw new Error("no file");
    const read = async (start?: number, end?: number) => [
      ...new Uint8Array(await entry.file.slice(start, end).arrayBuffer()),
    ];
    expect(await read(2, 5)).toEqual([2, 3, 4]);
    expect(await read(8, 100)).toEqual([8, 9]);
    expect(await read(-3)).toEqual([7, 8, 9]);
    expect(await read(6, 2)).toEqual([]);
    expect(new Uint8Array(await entry.file.arrayBuffer())).toHaveLength(10);
  });
});

describe("IngestHost", () => {
  const manifest = [
    { id: "ct", plugin: "ygg.volume@1", name: "CT", formats: ["dicom" as const] },
    { id: "photo", plugin: "ygg.image2d@1", name: "Photo" },
  ] as never;

  it("routes DICOM to the volume plugin and groups it by patient, study and series", async () => {
    const root = join(folder(), "upload");
    mkdirSync(root);
    const { files } = ctSeries("Doe^Jane", { slices: 3, size: 8, patientId: "MRN-5" });
    for (const [i, bytes] of files.entries()) writeFileSync(join(root, `${i}.dcm`), bytes);
    writeFileSync(join(root, "notes.txt"), "not an image");
    writeFileSync(join(root, "clip.avi"), "RIFF\0\0\0\0AVI LIST");
    const host = new IngestHost(manifest);
    const scan = await host.scan(await listFiles(root));
    expect(scan.series).toHaveLength(1);
    const [found] = scan.series;
    expect(found?.plugin).toBe("ygg.volume@1");
    expect(found?.scanned.patient).toBe("MRN-5");
    expect(found?.scanned.assets).toHaveLength(3);
    expect(scan.unrecognized.map(({ path }) => path)).toEqual([
      "upload/clip.avi",
      "upload/notes.txt",
    ]);
    expect(scan.rejected).toEqual([]);
  });
});
