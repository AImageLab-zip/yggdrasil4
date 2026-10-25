import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type SignalPosition, type SignalServices, validatePayload } from "@yggdrasil/plugin-api";
import { renderInput } from "@yggdrasil/plugin-api/testing";
import type { SignalIntervalConfig } from "@yggdrasil/specs";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { describe, expect, test, vi } from "vitest";
import { signalEvent, signalInterval } from "../src/index.ts";

const config = {
  labels: [
    { id: "qrs", name: "QRS complex", color: "#E5484D" },
    { id: "r", name: "R peak", color: "#0091FF" },
  ],
} as SignalIntervalConfig;

/** A waveform viewer at `time` with a selection, which seeks when asked. */
function viewer(time: number, selection?: [number, number]) {
  const position: SignalPosition = {
    time,
    duration: 10,
    channels: ["MLII", "V5"],
    ...(selection && { selection }),
  };
  const signal: SignalServices = {
    subscribe: () => () => undefined,
    position: () => position,
    seek: vi.fn(),
  };
  return signal;
}

describe("signal intervals", () => {
  test("mark the viewer's selection, list, show and remove", async () => {
    const user = userEvent.setup();
    const signal = viewer(1.2, [0.2301234567, 0.33]);
    const onChange = renderInput(signalInterval, config, {
      services: { signal },
      initial: { intervals: [{ label: "qrs", start: 1, end: 1.1, channels: [1] }] },
    });
    expect(screen.getByText("Selection 0:00.230 – 0:00.330")).toBeTruthy();
    expect(screen.getByText("on V5")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Mark the selection" }));
    expect(onChange).toHaveBeenLastCalledWith({
      intervals: [
        { label: "qrs", start: 0.230123, end: 0.33 },
        { label: "qrs", start: 1, end: 1.1, channels: [1] },
      ],
    });
    const show = screen.getAllByRole("button", { name: "Show QRS complex" });
    await user.click(show[1] as HTMLElement);
    expect(signal.seek).toHaveBeenCalledWith(1);
    for (let i = 0; i < 2; i++) {
      const [remove] = screen.getAllByRole("button", { name: "Remove QRS complex" });
      await user.click(remove as HTMLElement);
    }
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    await expectNoAxeViolations();
  });

  test("checks labels, order and channels", () => {
    const check = (body: unknown) => {
      const result = validatePayload(signalInterval, { body }, config);
      return result.ok ? undefined : result.problems.map(({ code }) => code);
    };
    expect(check({ intervals: [{ label: "qrs", start: 1, end: 2 }] })).toBeUndefined();
    expect(check({ intervals: [{ label: "nope", start: 1, end: 2 }] })).toEqual(["unknown-label"]);
    expect(check({ intervals: [{ label: "qrs", start: 2, end: 1 }] })).toEqual([
      "end-before-start",
    ]);
    expect(check({ intervals: [{ label: "qrs", start: 1, end: 2, channels: [2, 1] }] })).toEqual([
      "channels-unordered",
    ]);
  });
});

describe("signal events", () => {
  test("mark the cursor once per label and time", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(signalEvent, config, { services: { signal: viewer(0.552) } });
    await user.click(screen.getByRole("button", { name: "Mark the cursor" }));
    expect(onChange).toHaveBeenLastCalledWith({ events: [{ label: "qrs", time: 0.552 }] });
  });

  test("without a viewer, say so", () => {
    renderInput(signalEvent, config, {});
    expect(screen.getByText("Open the recording to mark it.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mark the cursor" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  test("refuses the same event twice", () => {
    const result = validatePayload(
      signalEvent,
      {
        body: {
          events: [
            { label: "r", time: 1 },
            { label: "r", time: 1 },
          ],
        },
      },
      config,
    );
    expect(result.ok ? [] : result.problems.map(({ code }) => code)).toEqual(["duplicate-event"]);
  });
});

describe("extent and comparison", () => {
  test("signal intervals last seconds and compare by overlap, channels aside", () => {
    const a = { intervals: [{ label: "seizure", start: 1, end: 3, channels: [0] }] };
    const b = { intervals: [{ label: "seizure", start: 2, end: 5 }] };
    const any = {} as never;
    expect(signalInterval.extent?.of?.(a as never, any)).toEqual([
      { label: "seizure", value: 2, unit: "s" },
    ]);
    expect(signalInterval.compare?.of?.(a as never, b as never, any)).toEqual([
      { label: "seizure", a: 2, b: 3, both: 1 },
    ]);
  });

  test("events compare by time", () => {
    const a = { events: [{ label: "r", time: 1 }] };
    const b = { events: [{ label: "r", time: 1.5 }] };
    const any = {} as never;
    expect(signalEvent.extent?.of?.(a as never, any)).toEqual([
      { label: "r", value: 1, unit: "1" },
    ]);
    expect(signalEvent.compare?.of?.(a as never, b as never, any)).toEqual([
      { label: "r", distance: 0.5, unit: "s", a: 1, b: 1 },
    ]);
  });
});
