import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  parseTimePosition,
  type TimeAxisPosition,
  type TimeAxisServices,
  validatePayload,
} from "@yggdrasil/plugin-api";
import { renderInput } from "@yggdrasil/plugin-api/testing";
import type { TemporalPhasesBody, TemporalPhasesConfig } from "@yggdrasil/specs";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { describe, expect, test, vi } from "vitest";
import { phasesOf, sortMarkers, temporalPhases } from "../src/index.ts";

const config = {
  labels: [
    { id: "prep", name: "Preparation", color: "#0091FF" },
    { id: "cut", name: "Dissection", color: "#E5484D" },
  ],
} as TemporalPhasesConfig;

const times = Array.from({ length: 30 }, (_, i) => i / 10);

/** A time axis at `position`, which moves when asked. */
function axis(start: TimeAxisPosition) {
  let position = start;
  const listeners = new Set<() => void>();
  const seek = vi.fn((to: { time: number } | { frame: number }) => {
    position =
      "frame" in to
        ? { ...position, frame: to.frame, time: times[to.frame] ?? 0 }
        : { ...position, time: to.time };
    for (const listener of listeners) listener();
  });
  const timeAxis: TimeAxisServices = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    position: () => position,
    seek,
  };
  return { timeAxis, seek };
}

const video = (frame: number): TimeAxisPosition => ({
  kind: "video",
  frame,
  time: times[frame] ?? 0,
  times,
  duration: 3,
});

describe("phases", () => {
  test("each marker starts a phase until the next, the last until the end", () => {
    const body: TemporalPhasesBody = {
      markers: [
        { label: "prep", time: 0.5, frame: 5 },
        { label: "cut", time: 1.2, frame: 12 },
      ],
      duration: 3,
      frames: 30,
    };
    expect(phasesOf(body)).toEqual([
      { label: "prep", index: 0, start: 0.5, end: 1.2, startFrame: 5, endFrame: 11 },
      { label: "cut", index: 1, start: 1.2, end: 3, startFrame: 12, endFrame: 29 },
    ]);
    expect(temporalPhases.extent?.of?.(body, config)).toEqual([
      { label: "prep", value: 0.7, unit: "s" },
      { label: "cut", value: 1.8, unit: "s" },
    ]);
    const other: TemporalPhasesBody = {
      markers: [
        { label: "prep", time: 0 },
        { label: "cut", time: 1 },
      ],
      duration: 3,
    };
    const overlaps = temporalPhases.compare?.of?.(body, other, config) ?? [];
    const both = (part: (typeof overlaps)[number]) => ("both" in part ? part.both : Number.NaN);
    expect(overlaps.map((part) => [part.label, Math.round(both(part) * 10) / 10])).toEqual([
      ["prep", 0.5],
      ["cut", 1.8],
    ]);
  });

  test("sorts markers, one per place", () => {
    expect(
      sortMarkers([
        { label: "cut", time: 1, frame: 10 },
        { label: "prep", time: 0, frame: 0 },
        { label: "prep", time: 1, frame: 10 },
      ]),
    ).toEqual([
      { label: "prep", time: 0, frame: 0 },
      { label: "prep", time: 1, frame: 10 },
    ]);
  });

  test("checks labels, order and the end", () => {
    const check = (body: unknown) => {
      const result = validatePayload(temporalPhases, { body }, config);
      return result.ok ? undefined : result.problems.map(({ code }) => code);
    };
    expect(check({ markers: [{ label: "prep", time: 0 }], duration: 3 })).toBeUndefined();
    expect(check({ markers: [{ label: "nope", time: 0 }], duration: 3 })).toEqual([
      "unknown-label",
    ]);
    expect(
      check({
        markers: [
          { label: "prep", time: 1 },
          { label: "cut", time: 1 },
        ],
        duration: 3,
      }),
    ).toEqual(["markers-unordered"]);
    expect(check({ markers: [{ label: "prep", time: 4 }], duration: 3 })).toEqual([
      "marker-after-end",
    ]);
    expect(
      check({ markers: [{ label: "prep", time: 1, frame: 30 }], duration: 3, frames: 30 }),
    ).toEqual(["marker-after-end"]);
  });

  test("start phases at the video's frame, move and remove them", async () => {
    const user = userEvent.setup();
    const { timeAxis } = axis(video(4));
    const onChange = renderInput(temporalPhases, config, { services: { timeAxis } });
    expect(screen.getByText("Frame 5 · 0:00.400")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Start Preparation here" }));
    expect(onChange).toHaveBeenLastCalledWith({
      markers: [{ label: "prep", time: 0.4, frame: 4 }],
      duration: 3,
      frames: 30,
    });
    await expectNoAxeViolations();
  });

  test("lists phases, shows their start, moves and removes them", async () => {
    const user = userEvent.setup();
    const { timeAxis, seek } = axis(video(20));
    const value: TemporalPhasesBody = {
      markers: [
        { label: "prep", time: 0.4, frame: 4 },
        { label: "cut", time: 1.2, frame: 12 },
      ],
      duration: 3,
      frames: 30,
    };
    const onChange = renderInput(temporalPhases, config, {
      services: { timeAxis },
      initial: value,
    });
    expect(screen.getByText("0:00.400 – 0:01.200")).toBeTruthy();
    expect(screen.getByText("frames 13–30")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Start Preparation here instead" }));
    expect(onChange).toHaveBeenLastCalledWith({
      markers: [
        { label: "cut", time: 1.2, frame: 12 },
        { label: "prep", time: 2, frame: 20 },
      ],
      duration: 3,
      frames: 30,
    });
    await user.click(screen.getByRole("button", { name: "Show the start of Dissection" }));
    expect(seek).toHaveBeenLastCalledWith({ frame: 12 });
    await user.click(screen.getByRole("button", { name: "Remove Dissection" }));
    expect(onChange).toHaveBeenLastCalledWith({
      markers: [{ label: "prep", time: 2, frame: 20 }],
      duration: 3,
      frames: 30,
    });
  });

  test("on a recording, marks the cursor in seconds", async () => {
    const user = userEvent.setup();
    const { timeAxis } = axis({ kind: "signal", time: 12.5, duration: 60, channels: ["II"] });
    const onChange = renderInput(temporalPhases, config, { services: { timeAxis } });
    expect(screen.getByText("Cursor 0:12.500")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Start Preparation here" }));
    expect(onChange).toHaveBeenLastCalledWith({
      markers: [{ label: "prep", time: 12.5 }],
      duration: 60,
    });
  });

  test("without a player, say so", () => {
    renderInput(temporalPhases, config, {});
    expect(screen.getByText("Open the video or recording to mark its phases.")).toBeTruthy();
  });
});

describe("typed positions", () => {
  test("frames from 1, timecodes and seconds", () => {
    expect(parseTimePosition("125")).toEqual({ frame: 124 });
    expect(parseTimePosition("0")).toBeNull();
    expect(parseTimePosition("1:02.5")).toEqual({ time: 62.5 });
    expect(parseTimePosition("1:02:03.25")).toEqual({ time: 3723.25 });
    expect(parseTimePosition(" 62.5s ")).toEqual({ time: 62.5 });
    expect(parseTimePosition("1:75")).toBeNull();
    expect(parseTimePosition("abc")).toBeNull();
  });
});
