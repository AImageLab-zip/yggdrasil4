import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type MediaPosition, type MediaServices, validatePayload } from "@yggdrasil/plugin-api";
import { renderInput } from "@yggdrasil/plugin-api/testing";
import type { TemporalIntervalBody, TemporalIntervalConfig } from "@yggdrasil/specs";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { describe, expect, test, vi } from "vitest";
import { temporalFrameTag, temporalInterval, withEnd } from "../src/index.ts";

const config = {
  labels: [
    { id: "dissection", name: "Dissection", color: "#E5484D" },
    { id: "bleeding", name: "Bleeding", color: "#0091FF" },
  ],
} as TemporalIntervalConfig;

const times = Array.from({ length: 30 }, (_, i) => i / 10);

/** A player at `frame`, which seeks when asked. */
function player(frame: number) {
  let position: MediaPosition = { frame, time: times[frame] ?? 0, times };
  const listeners = new Set<() => void>();
  const seek = vi.fn((next: number) => {
    position = { frame: next, time: times[next] ?? 0, times };
    for (const listener of listeners) listener();
  });
  const media: MediaServices = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    position: () => position,
    seek,
  };
  return { media, seek };
}

describe("intervals", () => {
  test("start at the player's frame, end later, in order", async () => {
    const user = userEvent.setup();
    const { media, seek } = player(4);
    const onChange = renderInput(temporalInterval, config, { services: { media } });
    expect(screen.getByText("Frame 5 · 0:00.400")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Start an interval here" }));
    expect(onChange).toHaveBeenLastCalledWith({
      intervals: [{ label: "dissection", start: 4, end: 4, startTime: 0.4, endTime: 0.4 }],
    });
    media.seek(12);
    // While the interval is open, the main button ends it (the row's icon does too).
    const [end] = await screen.findAllByRole("button", { name: "End Dissection here" });
    expect(end?.dataset.guide).toBe("temporal-end");
    await user.click(end as HTMLElement);
    expect(onChange).toHaveBeenLastCalledWith({
      intervals: [{ label: "dissection", start: 4, end: 12, startTime: 0.4, endTime: 1.2 }],
    });
    expect(screen.getByRole("button", { name: "Start an interval here" })).toBeTruthy();
    // An end before the start swaps them.
    media.seek(2);
    await user.click(await screen.findByRole("button", { name: "End Dissection here" }));
    expect(onChange).toHaveBeenLastCalledWith({
      intervals: [{ label: "dissection", start: 2, end: 4, startTime: 0.2, endTime: 0.4 }],
    });
    await user.click(screen.getByRole("button", { name: "Show the end of Dissection" }));
    expect(seek).toHaveBeenLastCalledWith(4);
    await expectNoAxeViolations();
    await user.click(screen.getByRole("button", { name: "Remove Dissection" }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  test("without a player, show the intervals only", () => {
    renderInput(temporalInterval, config, {
      initial: {
        intervals: [{ label: "bleeding", start: 0, end: 9, startTime: 0, endTime: 0.9 }],
      } as TemporalIntervalBody,
    });
    expect(screen.getByText("Open the video to mark frames.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start an interval here" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByText("0:00.000 – 0:00.900 (frames 1–10)")).toBeTruthy();
  });

  test("withEnd keeps the ends in order", () => {
    const interval = { label: "a", start: 5, end: 9, startTime: 0.5, endTime: 0.9 };
    expect(withEnd(interval, "start", { frame: 12, time: 1.2 })).toEqual({
      label: "a",
      start: 9,
      end: 12,
      startTime: 0.9,
      endTime: 1.2,
    });
  });
});

describe("frame tags", () => {
  test("tag the player's frame once per label", async () => {
    const user = userEvent.setup();
    const { media } = player(7);
    const onChange = renderInput(temporalFrameTag, config, { services: { media } });
    await user.click(screen.getByRole("button", { name: "Tag this frame" }));
    expect(onChange).toHaveBeenLastCalledWith({
      tags: [{ label: "dissection", frame: 7, time: 0.7 }],
    });
    expect(screen.getByRole("button", { name: "Tag this frame" })).toHaveProperty("disabled", true);
    await expectNoAxeViolations();
  });
});

describe("payloads", () => {
  test("refuse unknown labels, reversed intervals and duplicate tags", () => {
    const interval = validatePayload(
      temporalInterval,
      {
        body: {
          intervals: [
            { label: "nope", start: 0, end: 1, startTime: 0, endTime: 0.1 },
            { label: "bleeding", start: 5, end: 1, startTime: 0.5, endTime: 0.1 },
          ],
        },
      },
      config,
    );
    expect(interval.ok ? [] : interval.problems.map((p) => p.code)).toEqual([
      "unknown-label",
      "end-before-start",
    ]);
    const tags = validatePayload(
      temporalFrameTag,
      {
        body: {
          tags: [
            { label: "bleeding", frame: 3, time: 0.3 },
            { label: "bleeding", frame: 3, time: 0.3 },
          ],
        },
      },
      config,
    );
    expect(tags.ok ? [] : tags.problems.map((p) => p.code)).toEqual(["duplicate-tag"]);
  });
});

describe("extent and comparison", () => {
  const interval = (label: string, start: number, end: number) => ({
    label,
    start,
    end,
    startTime: start / 10,
    endTime: end / 10,
  });

  test("intervals last whole frames and compare by temporal overlap", () => {
    const a = { intervals: [interval("dissection", 0, 9), interval("bleeding", 4, 4)] };
    const b = { intervals: [interval("dissection", 5, 14)] } as TemporalIntervalBody;
    expect(temporalInterval.extent?.of?.(a as TemporalIntervalBody, config)).toEqual([
      { label: "dissection", value: 10, unit: "frames" },
      { label: "bleeding", value: 1, unit: "frames" },
    ]);
    expect(temporalInterval.compare?.measure).toBe("overlap");
    expect(temporalInterval.compare?.of?.(a as TemporalIntervalBody, b, config)).toEqual([
      { label: "dissection", a: 10, b: 10, both: 5 },
      { label: "bleeding", a: 1, b: 0, both: 0 },
    ]);
  });

  test("frame tags count per label and compare by frame distance", () => {
    const tags = (...frames: number[]) => ({
      tags: frames.map((frame) => ({ label: "dissection", frame, time: frame / 10 })),
    });
    const a = tags(2, 20) as Parameters<NonNullable<typeof temporalFrameTag.validate>>[0];
    const b = tags(4) as typeof a;
    const tagConfig = config as unknown as Parameters<
      NonNullable<typeof temporalFrameTag.validate>
    >[1];
    expect(temporalFrameTag.extent?.of?.(a, tagConfig)).toEqual([
      { label: "dissection", value: 2, unit: "1" },
    ]);
    // 2 → 4 (2), 20 → 4 (16), 4 → 2 (2): mean 20 / 3.
    expect(temporalFrameTag.compare?.of?.(a, b, tagConfig)).toEqual([
      { label: "dissection", distance: 20 / 3, unit: "frames", a: 2, b: 1 },
    ]);
  });
});
