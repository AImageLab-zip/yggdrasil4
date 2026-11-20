import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { averageAt, quietSlots, step, weekdayOrder, weeklyPattern } from "./activity.ts";

// Rome: UTC+1 in winter, UTC+2 in summer; summer time began on 29 March 2026 at 02:00.
const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "Europe/Rome";
});
afterAll(() => {
  process.env.TZ = zone;
});

describe("weekly pattern", () => {
  it("averages active accounts per local weekday and hour over the weeks covered", () => {
    const now = new Date("2026-11-24T12:00:00Z");
    const pattern = weeklyPattern(
      [
        // Tuesdays 13:00 UTC = 14:00 in Rome; the first is three weeks before now.
        { hour: "2026-11-03T13:00:00Z", users: 2 },
        { hour: "2026-11-10T13:00:00Z", users: 4 },
        { hour: "2026-11-17T13:00:00Z", users: 3 },
        { hour: "2026-11-18T23:00:00Z", users: 6 },
      ],
      now,
    );
    expect(pattern.weeks).toBe(3);
    expect(pattern.empty).toBe(false);
    expect(pattern.average[2]?.[14]).toBe(3);
    expect(pattern.average[2]?.[13]).toBe(0);
    // Wednesday 23:00 UTC is Thursday 00:00 in Rome.
    expect(pattern.average[4]?.[0]).toBe(2);
    expect(averageAt(pattern, new Date(2026, 10, 24, 14, 30))).toBe(3);
  });

  it("puts summer hours where the local clock had them", () => {
    const pattern = weeklyPattern(
      [{ hour: "2026-07-07T13:00:00Z", users: 1 }],
      new Date("2026-07-08T00:00:00Z"),
    );
    expect(pattern.weeks).toBe(1);
    expect(pattern.average[2]?.[15]).toBe(1);
  });

  it("is empty without data", () => {
    const pattern = weeklyPattern([], new Date());
    expect(pattern).toMatchObject({ empty: true, weeks: 1 });
    expect(pattern.average.flat().every((value) => value === 0)).toBe(true);
  });
});

describe("quiet slots", () => {
  it("starts at the next full hour and prefers the sooner of equal hours", () => {
    const now = new Date(2026, 10, 7, 18, 20);
    const busy = weeklyPattern(
      Array.from({ length: 7 * 24 }, (_, i) => ({
        hour: new Date(Date.UTC(2026, 10, 2) + i * 3_600_000).toISOString(),
        users: 5,
      })),
      new Date(2026, 10, 8),
    );
    const slots = quietSlots(busy, now);
    expect(slots.map((slot) => slot.start)).toEqual([
      new Date(2026, 10, 7, 19),
      new Date(2026, 10, 7, 20),
      new Date(2026, 10, 7, 21),
    ]);
    expect(quietSlots(busy, new Date(2026, 10, 7, 18))[0]?.start).toEqual(
      new Date(2026, 10, 7, 19),
    );
  });

  it("picks the lowest averages, listed by time", () => {
    const now = new Date(2026, 10, 7, 12);
    const hours = Array.from({ length: 7 * 24 }, (_, i) => {
      const at = new Date(2026, 10, 1, 0);
      at.setTime(at.getTime() + i * 3_600_000);
      // Every hour busy but 03:00 (one account) and Monday 05:00 (none).
      const users = at.getHours() === 3 ? 1 : at.getDay() === 1 && at.getHours() === 5 ? 0 : 9;
      return { hour: at.toISOString(), users };
    });
    const slots = quietSlots(weeklyPattern(hours, new Date(2026, 10, 8)), now);
    expect(
      slots.map((slot) => [slot.start.getDate(), slot.start.getHours(), slot.average]),
    ).toEqual([
      [8, 3, 1],
      [9, 3, 1],
      [9, 5, 0],
    ]);
  });

  it("can leave out the next hours and prefer the night on a quiet instance", () => {
    const flat = weeklyPattern([], new Date());
    const now = new Date(2026, 10, 20, 9, 53);
    const slots = quietSlots(flat, now, 3, 7, { leadHours: 24, preferNight: true });
    for (const slot of slots) {
      expect(slot.start.getTime()).toBeGreaterThan(now.getTime() + 24 * 3_600_000);
      expect(slot.start.getHours()).toBeLessThan(6);
    }
    expect(slots.map((slot) => [slot.start.getDate(), slot.start.getHours()])).toEqual([
      [22, 0],
      [22, 1],
      [22, 2],
    ]);
  });

  it("steps over the hour summer time skips", () => {
    const flat = weeklyPattern([], new Date());
    const slots = quietSlots(flat, new Date(2026, 2, 28, 23, 30));
    expect(slots.map((slot) => slot.start.getHours())).toEqual([0, 1, 3]);
    expect(slots[2]?.start.getTime()).toBe(Date.parse("2026-03-29T01:00:00Z"));
  });
});

describe("weekdays", () => {
  it("start on the locale's first day", () => {
    expect(weekdayOrder("it-IT")).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(weekdayOrder("en-US")[0]).toBe(0);
    expect(weekdayOrder("not a locale")).toEqual([1, 2, 3, 4, 5, 6, 0]);
  });
});

describe("heatmap steps", () => {
  it("are 0 for none, then 1 to 5", () => {
    expect(step(0, 10)).toBe(0);
    expect(step(0.1, 10)).toBe(1);
    expect(step(10, 10)).toBe(5);
    expect(step(5, 10)).toBe(3);
    expect(step(3, 0)).toBe(0);
  });
});
