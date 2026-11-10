// @vitest-environment node
import { readFileSync } from "node:fs";
import type { Manifest } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import type { OfferedProcessor } from "./catalog.ts";
import { isProblem, type ParsedDescriptor, parseDescriptor } from "./descriptor.ts";
import { installationProcessorFor, offersFor } from "./installation.ts";

// Which processor publishing registers for a manifest entry: only one the installation runs
// (its catalog entry names keys), only per-job, and the exact file the admin chose when the
// catalog offers it.

const THRESHOLD = new URL(
  "../../../../sdk/python-processor/examples/threshold/descriptor.json",
  import.meta.url,
);
const KEYS = { x25519: btoa("x".repeat(32)), ed25519: btoa("e".repeat(32)) };
const OTHER = { x25519: btoa("y".repeat(32)), ed25519: btoa("f".repeat(32)) };

async function parsed(text: string): Promise<ParsedDescriptor> {
  const result = await parseDescriptor(new TextEncoder().encode(text));
  if (isProblem(result)) throw new Error("not a descriptor");
  return result;
}

function offer(descriptor: ParsedDescriptor, publicKeys: typeof KEYS | null): OfferedProcessor {
  return { id: crypto.randomUUID(), parsed: descriptor, image: null, note: null, publicKeys };
}

const manifest = {
  modalities: [],
  tasks: [
    { id: "mask", type: "ygg.segmentation.labelmap@1", config: { labels: [{ id: "foreground" }] } },
  ],
  processors: [
    {
      id: "threshold",
      trigger: "on-upload",
      access: "per-job",
      outputs: [{ output: "mask", task: "mask" }],
    },
  ],
} as unknown as Manifest;
const entry = manifest.processors?.[0];

describe("installation processors", () => {
  it("registers only what the installation runs, per job, that fits the entry", async () => {
    const text = readFileSync(THRESHOLD, "utf8");
    const threshold = await parsed(text);
    if (!entry) throw new Error("no entry");
    expect(installationProcessorFor(entry, manifest, [offer(threshold, null)])).toBeUndefined();
    expect(installationProcessorFor(entry, manifest, [offer(threshold, KEYS)])).toEqual({
      descriptor: threshold,
      keys: KEYS,
    });
    const full = await parsed(text.replace('"per-job"', '"full-project"'));
    expect(installationProcessorFor(entry, manifest, [offer(full, KEYS)])).toBeUndefined();
  });

  it("registers the catalog entry with the bytes the admin chose, never another", async () => {
    const text = readFileSync(THRESHOLD, "utf8");
    const first = await parsed(text);
    const second = await parsed(`${text}\n`);
    if (!entry) throw new Error("no entry");
    const offered = [offer(first, KEYS), offer(second, OTHER)];
    expect(installationProcessorFor(entry, manifest, offered, second)?.keys).toEqual(OTHER);
    // The admin chose an entry of the same processor that names no keys: nothing to register.
    const chosen = await parsed(`${text}\n\n`);
    expect(
      installationProcessorFor(entry, manifest, [...offered, offer(chosen, null)], chosen),
    ).toBeUndefined();
    // Chosen on another device: only when one entry with keys fits.
    expect(installationProcessorFor(entry, manifest, offered)).toBeUndefined();
    expect(installationProcessorFor(entry, manifest, [offer(first, KEYS)])?.keys).toEqual(KEYS);
  });
  it("prefers the catalog entry the manifest entry is named after", async () => {
    // Two processors that both fit the entry (as SAM 2 and nnInteractive both fit an
    // interactive volume segmentation): the entry `threshold` names the threshold one.
    const text = readFileSync(THRESHOLD, "utf8");
    const id = (JSON.parse(text) as { id: string }).id;
    const threshold = await parsed(text);
    const other = await parsed(text.replace(`"${id}"`, '"org.example.other-segmenter"'));
    if (!entry) throw new Error("no entry");
    for (const offered of [
      [offer(other, OTHER), offer(threshold, KEYS)],
      [offer(threshold, KEYS), offer(other, OTHER)],
    ]) {
      expect(offersFor(entry, manifest, offered).map((o) => o.parsed)).toEqual([threshold]);
      expect(installationProcessorFor(entry, manifest, offered)?.keys).toEqual(KEYS);
    }
    // An entry named after neither: both fit, none is preferred, nothing is registered.
    const unnamed = { ...entry, id: "segmenter" };
    const both = [offer(other, OTHER), offer(threshold, KEYS)];
    expect(offersFor(unnamed, manifest, both)).toHaveLength(2);
    expect(installationProcessorFor(unnamed, manifest, both)).toBeUndefined();
    // The wizard's second entry of a processor is named `threshold-2`.
    expect(offersFor({ ...entry, id: "threshold-2" }, manifest, both).map((o) => o.parsed)).toEqual(
      [threshold],
    );
  });
});
