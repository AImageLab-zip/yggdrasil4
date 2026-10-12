import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  bufferSource,
  deidentifyMp4,
  deidentifyWebm,
  mp4Track,
  type VideoTrack,
  webmTrack,
} from "../src/video/index.ts";

/**
 * Fixtures made with FFmpeg 8 (`lavfi` sources): 64 × 48, 10 frames per second, 3 s, frame n of
 * luma 8n, a key frame every 10 frames; H.264 High with two B-frames (`frames.mp4`, and with the
 * movie box first, `frames-faststart.mp4`) and VP9 (`frames.webm`); identifying metadata planted
 * (title, comment, artist, creation time, location). `audio.*` add an audio track whose title
 * names a doctor (AAC in MP4, Opus in WebM).
 */
const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./video/${name}`, import.meta.url)));

const IDENTIFYING = ["Rossi", "Bianchi", "Ospedale", "44.6471", "Lavf", "2026"];
const leaks = (bytes: Uint8Array) => {
  const text = Buffer.from(bytes).toString("latin1");
  return IDENTIFYING.filter((word) => text.includes(word));
};

function expectFrames(track: VideoTrack) {
  expect(track.samples).toHaveLength(30);
  expect(track.times).toHaveLength(30);
  expect(track.times[0]).toBe(0);
  expect(track.times[29]).toBeCloseTo(2.9, 6);
  expect(track.duration).toBeCloseTo(3, 6);
  expect([track.width, track.height]).toEqual([64, 48]);
  // Every frame once, in presentation order.
  expect([...track.decodeIndex].map((i) => track.samples[i]?.frame)).toEqual(
    Array.from({ length: 30 }, (_, i) => i),
  );
  expect(track.samples.filter((sample) => sample.key).map((sample) => sample.frame)).toEqual([
    0, 10, 20,
  ]);
}

describe("MP4", () => {
  it("lays out the video track's frames, with B-frames reordered", async () => {
    for (const name of ["frames.mp4", "frames-faststart.mp4"]) {
      const track = await mp4Track(bufferSource(fixture(name)));
      expectFrames(track);
      expect(track.codec).toMatch(/^avc1\.6400/);
      expect(track.description?.[0]).toBe(1);
      // B-frames: decode order differs from presentation order.
      expect(track.samples.map((sample) => sample.frame).slice(0, 4)).not.toEqual([0, 1, 2, 3]);
    }
  });

  it("strips the metadata without moving a sample", async () => {
    for (const name of ["frames.mp4", "frames-faststart.mp4", "audio.mp4"]) {
      const input = fixture(name);
      expect(leaks(input).length).toBeGreaterThan(0);
      const { bytes, changes, track } = await deidentifyMp4(input);
      expect(leaks(bytes)).toEqual([]);
      expect(bytes.length).toBe(input.length);
      expect(changes.map(({ field }) => field)).toEqual(
        expect.arrayContaining(name === "audio.mp4" ? ["moov.udta"] : ["moov.udta", "mvhd.times"]),
      );
      // The same samples, byte for byte, where the track says they are.
      const again = await mp4Track(bufferSource(bytes));
      expect(again).toEqual(track);
      for (const sample of track.samples) {
        expect(bytes.subarray(sample.offset, sample.offset + sample.size)).toEqual(
          input.subarray(sample.offset, sample.offset + sample.size),
        );
      }
    }
  });

  it("removes other tracks and zeroes their samples", async () => {
    const input = fixture("audio.mp4");
    const { bytes, changes } = await deidentifyMp4(input);
    expect(changes).toContainEqual({ field: "trak (soun)", action: "X" });
    const text = Buffer.from(bytes).toString("latin1");
    expect(text.split("trak").length - 1).toBe(1);
    expect(bytes.filter((byte) => byte !== 0).length).toBeLessThan(
      input.filter((byte) => byte !== 0).length - 1000,
    );
  });

  it("refuses what it cannot read", async () => {
    await expect(deidentifyMp4(fixture("frames.webm"))).rejects.toMatchObject({ code: "format" });
    await expect(deidentifyMp4(fixture("frames.mp4").subarray(0, 1000))).rejects.toMatchObject({
      code: "format",
    });
  });
});

describe("WebM", () => {
  it("lays out the video track's frames", async () => {
    const track = await webmTrack(bufferSource(fixture("frames.webm")));
    expectFrames(track);
    expect(track.codec).toBe("vp09.00.10.08");
    expect(track.description).toBeUndefined();
  });

  it("strips the metadata and other tracks without moving a block", async () => {
    for (const name of ["frames.webm", "audio.webm"]) {
      const input = fixture(name);
      expect(leaks(input).length).toBeGreaterThan(0);
      const { bytes, changes, track } = await deidentifyWebm(input);
      expect(leaks(bytes)).toEqual([]);
      expect(bytes.length).toBe(input.length);
      expect(changes.map(({ field }) => field)).toEqual(
        expect.arrayContaining(["Info.Title", "Tags"]),
      );
      expect(await webmTrack(bufferSource(bytes))).toEqual(track);
    }
    const { changes } = await deidentifyWebm(fixture("audio.webm"));
    expect(changes).toContainEqual({ field: "TrackEntry (audio)", action: "X" });
    expect(changes).toContainEqual({ field: "Block (other track)", action: "X" });
  });

  it("refuses what it cannot read", async () => {
    await expect(deidentifyWebm(fixture("frames.mp4"))).rejects.toMatchObject({ code: "format" });
  });
});
