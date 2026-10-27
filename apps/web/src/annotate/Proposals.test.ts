import { uuidv7 } from "@yggdrasil/crypto";
import { describe, expect, it } from "vitest";
import type { Annotation, OpenedAnnotation } from "./api.ts";
import { jobFrames } from "./Proposals.tsx";

const video = uuidv7();
// Annotation IDs in the order made (UUIDv7s of one millisecond need not sort so).
let made = 0;
const nextId = () => `0192f000-0000-7000-8000-${(++made).toString(16).padStart(12, "0")}`;

function mask(
  frame: number | null,
  {
    job = "job-a",
    task = "tissue",
    target = video,
    processor = true,
    deleted = false,
    readable = true,
  }: {
    job?: string;
    task?: string;
    target?: string;
    processor?: boolean;
    deleted?: boolean;
    readable?: boolean;
  } = {},
): OpenedAnnotation {
  const row = {
    id: nextId(),
    task: `${task}@1`,
    type: "ygg.segmentation.labelmap@1",
    target: { kind: "asset", id: target },
    status: processor ? "proposal" : "draft",
    revision: 1,
    deletedAt: deleted ? "2026-10-27T10:00:00Z" : null,
    frame,
    provenance: processor
      ? { actor: { kind: "processor", id: "sam2", version: "1.0.0" }, method: "automatic", job }
      : { actor: { kind: "user", id: uuidv7() }, method: "manual" },
  } as unknown as Annotation;
  return readable ? { row, body: { segments: [] } } : { row, error: "unreadable" };
}

describe("a propagation's frames", () => {
  it("lists one mask per frame of the same job, task and target, in frame order", () => {
    const first = mask(10);
    const earlier = mask(0);
    const replaced = mask(20);
    const newer = mask(20);
    const all = [
      first,
      replaced,
      earlier,
      newer,
      // Another job's, another task's, another video's, a member's, a deleted one, one that
      // does not open, and a mask of no frame: none of them.
      mask(30, { job: "job-b" }),
      mask(30, { task: "organs" }),
      mask(30, { target: uuidv7() }),
      mask(30, { processor: false }),
      mask(30, { deleted: true }),
      mask(30, { readable: false }),
      mask(null),
    ];
    expect(jobFrames(all, first)).toEqual([earlier, first, newer]);
    expect(jobFrames(all, newer)).toEqual([earlier, first, newer]);
  });

  it("has none for a member's mask or a mask of no frame", () => {
    const member = mask(10, { processor: false });
    const still = mask(null);
    expect(jobFrames([member, still, mask(10)], member)).toEqual([]);
    expect(jobFrames([member, still, mask(10)], still)).toEqual([]);
  });
});
