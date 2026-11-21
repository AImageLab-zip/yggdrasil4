import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../api/client.ts";
import {
  bannerState,
  dismiss,
  FAST_POLL,
  isOutage,
  type MaintenanceStatus,
  pollInterval,
  readDismissed,
  SLOW_POLL,
  whenKind,
} from "./maintenance.ts";

const NOW = Date.parse("2026-11-07T18:00:00Z");
const MIN = 60_000;

function status(
  window: { lead?: number; state?: "scheduled" | "in-progress" } | null,
  version = "4.1.0",
): MaintenanceStatus {
  return {
    version,
    window: window && {
      id: "w1",
      startsAt: new Date(NOW + (window.lead ?? 0)).toISOString(),
      durationMinutes: 10,
      state: window.state ?? "scheduled",
      note: "",
    },
  };
}

const base = { failing: false, firstVersion: "4.1.0", dismissed: new Set<string>(), now: NOW };

describe("maintenance banner", () => {
  it("says nothing without a window or a new version", () => {
    expect(bannerState({ ...base, status: status(null) })).toEqual({ kind: "none" });
    expect(bannerState({ ...base, status: undefined })).toEqual({ kind: "none" });
  });

  it("announces a scheduled window, dismissible until 10 minutes before", () => {
    const far = bannerState({ ...base, status: status({ lead: 25 * MIN }) });
    expect(far).toMatchObject({
      kind: "scheduled",
      id: "w1",
      durationMinutes: 10,
      dismissible: true,
    });
    const dismissed = new Set(["w1"]);
    expect(bannerState({ ...base, dismissed, status: status({ lead: 25 * MIN }) })).toEqual({
      kind: "none",
    });
    // Dismissed earlier, but now close: shown again, without the dismiss button.
    expect(bannerState({ ...base, dismissed, status: status({ lead: 9 * MIN }) })).toMatchObject({
      kind: "scheduled",
      dismissible: false,
    });
  });

  it("shows a scheduled window from a day before only", () => {
    expect(bannerState({ ...base, status: status({ lead: 25 * 60 * MIN }) })).toEqual({
      kind: "none",
    });
    expect(bannerState({ ...base, status: status({ lead: 23 * 60 * MIN }) })).toMatchObject({
      kind: "scheduled",
    });
  });

  it("carries the operator's public note", () => {
    const noted = status({ lead: 30 * MIN });
    if (noted.window) noted.window.note = "Uploads pause.";
    expect(bannerState({ ...base, status: noted })).toMatchObject({ note: "Uploads pause." });
  });

  it("says the window is starting once its time is reached", () => {
    expect(bannerState({ ...base, status: status({ lead: 0 }) })).toEqual({ kind: "starting" });
    expect(bannerState({ ...base, status: status({ lead: -MIN }) })).toEqual({ kind: "starting" });
  });

  it("says maintenance is in progress, also when the platform stops answering", () => {
    const running = status({ state: "in-progress", lead: -5 * MIN });
    expect(bannerState({ ...base, status: running })).toEqual({ kind: "in-progress" });
    expect(bannerState({ ...base, status: running, failing: true })).toEqual({
      kind: "in-progress",
    });
    expect(bannerState({ ...base, status: status({ lead: MIN }), failing: true })).toEqual({
      kind: "in-progress",
    });
    // An outage without an imminent window is not called maintenance.
    expect(bannerState({ ...base, status: status({ lead: 60 * MIN }), failing: true })).toEqual({
      kind: "none",
    });
    expect(bannerState({ ...base, status: status(null), failing: true })).toEqual({ kind: "none" });
  });

  it("offers a reload when the version changes, unless maintenance is in progress", () => {
    expect(bannerState({ ...base, status: status(null, "4.2.0") })).toEqual({
      kind: "new-version",
    });
    expect(bannerState({ ...base, status: status({ state: "in-progress" }, "4.2.0") })).toEqual({
      kind: "in-progress",
    });
    expect(bannerState({ ...base, firstVersion: undefined, status: status(null) })).toEqual({
      kind: "none",
    });
  });

  it("polls faster around a window", () => {
    expect(pollInterval(status(null), NOW)).toBe(SLOW_POLL);
    expect(pollInterval(status({ lead: 30 * MIN }), NOW)).toBe(SLOW_POLL);
    expect(pollInterval(status({ lead: 2 * MIN }), NOW)).toBe(FAST_POLL);
    expect(pollInterval(status({ state: "in-progress" }), NOW)).toBe(FAST_POLL);
    expect(pollInterval(status({ lead: 30 * MIN }), NOW, true)).toBe(FAST_POLL);
    expect(pollInterval(undefined, NOW, true)).toBe(SLOW_POLL);
  });

  it("counts network errors and gateway answers as an outage", () => {
    const answer = (code: number) => new ApiError(new Response(null, { status: code }), null);
    expect(isOutage(new TypeError("Failed to fetch"))).toBe(true);
    expect(isOutage(answer(502))).toBe(true);
    expect(isOutage(answer(503))).toBe(true);
    expect(isOutage(answer(504))).toBe(true);
    expect(isOutage(answer(500))).toBe(false);
    expect(isOutage(answer(404))).toBe(false);
  });
});

describe("when maintenance starts", () => {
  const now = new Date(2026, 10, 7, 18, 0);
  it("says minutes within the hour, else the day", () => {
    expect(whenKind(new Date(2026, 10, 7, 18, 25), now)).toEqual({ kind: "minutes", minutes: 25 });
    expect(whenKind(new Date(2026, 10, 7, 18, 0, 20), now)).toEqual({
      kind: "minutes",
      minutes: 1,
    });
    expect(whenKind(new Date(2026, 10, 7, 23, 30), now)).toEqual({ kind: "today" });
    expect(whenKind(new Date(2026, 10, 8, 7, 0), now)).toEqual({ kind: "tomorrow" });
    expect(whenKind(new Date(2026, 10, 9, 7, 0), now)).toEqual({ kind: "date" });
  });
});

describe("dismissed windows", () => {
  afterEach(() => sessionStorage.clear());
  it("are remembered in this tab", () => {
    expect(readDismissed().size).toBe(0);
    dismiss("a");
    expect(dismiss("b")).toEqual(new Set(["a", "b"]));
    expect(readDismissed()).toEqual(new Set(["a", "b"]));
    sessionStorage.setItem("ygg-maintenance-dismissed", "{not json");
    expect(readDismissed().size).toBe(0);
  });
});
