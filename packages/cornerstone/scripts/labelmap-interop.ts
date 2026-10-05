// Live TypeScript ⇄ Python labelmap cross-check, driven by
// sdk/python-processor/tests/test_labelmap_interop.py: reads labelmaps the Python SDK wrote and
// writes the same masks here, so both sides can compare the bytes (volume-v1 §6).

import { readFileSync } from "node:fs";
import type { VolumeGeometry } from "@yggdrasil/specs";
import { labelmapNifti, readLabelmap } from "../src/labelmapFile.ts";

interface Case {
  geometry: VolumeGeometry;
  wide: boolean;
  /** Voxel values, i fastest. */
  values: number[];
  /** The Python SDK's gzipped labelmap, in hex. */
  file: string;
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const cases = JSON.parse(readFileSync(0, "utf8")) as Case[];
const results = await Promise.all(
  cases.map(async ({ geometry, wide, values, file }) => {
    const read = await readLabelmap(new Uint8Array(Buffer.from(file, "hex")), geometry);
    const voxels = wide ? new Uint16Array(values) : new Uint8Array(values);
    return {
      read: Array.from(read.voxels),
      written: hex(labelmapNifti({ geometry, voxels })),
    };
  }),
);
process.stdout.write(JSON.stringify(results));
