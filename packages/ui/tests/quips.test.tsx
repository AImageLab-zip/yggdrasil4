import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createQuipDeck, QUIP_MS, QUIP_REDUCED_MS, Spinner } from "../src/index.ts";

/** A seeded generator, so a failing order can be replayed. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return state / 2 ** 32;
  };
}

describe("createQuipDeck", () => {
  test("repeats no quip until every one has been shown, round after round", () => {
    for (const seed of [1, 2, 3, 42]) {
      const deck = createQuipDeck(seeded(seed));
      let previous = -1;
      for (let round = 0; round < 5; round++) {
        const shown = Array.from({ length: 120 }, () => deck.next(120));
        expect(new Set(shown).size).toBe(120);
        expect(Math.min(...shown)).toBe(0);
        expect(Math.max(...shown)).toBe(119);
        // A new round never starts with the line just shown.
        expect(shown[0]).not.toBe(previous);
        previous = shown.at(-1) as number;
      }
    }
  });

  test("starts a new deck when the number of quips changes, and has none for none", () => {
    const deck = createQuipDeck(seeded(7));
    expect(deck.next(0)).toBe(-1);
    deck.next(10);
    const shown = Array.from({ length: 3 }, () => deck.next(3));
    expect(new Set(shown)).toEqual(new Set([0, 1, 2]));
  });
});

const QUIPS = ["Reslicing in three planes…", "Counting the slices twice…", "Shimming the field…"];

function reducedMotion(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: matches && query.includes("reduce"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

describe("Spinner with quips", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function quip(): string {
    const element = document.querySelector('[data-part="quip"]');
    expect(element?.getAttribute("aria-hidden")).toBe("true");
    return element?.textContent ?? "";
  }

  test("rotates a hidden quip every few seconds; screen readers keep the plain label", () => {
    reducedMotion(false);
    render(<Spinner label="Loading the volume…" quips={QUIPS} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Loading the volume…");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.className).toContain("sr-only");
    const seen = [quip()];
    for (let step = 0; step < QUIPS.length - 1; step++) {
      act(() => {
        vi.advanceTimersByTime(QUIP_MS);
      });
      seen.push(quip());
    }
    // Every quip once, in some order, before any repeats.
    expect(new Set(seen)).toEqual(new Set(QUIPS));
    expect(screen.getByRole("status").textContent).toBe("Loading the volume…");
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  test("rotates more slowly, without the fade, with reduced motion", () => {
    reducedMotion(true);
    render(<Spinner label="Loading the volume…" quips={QUIPS} />);
    const first = quip();
    expect(document.querySelector('[data-part="quip"]')?.className).toContain(
      "motion-reduce:animate-none",
    );
    act(() => {
      vi.advanceTimersByTime(QUIP_MS);
    });
    expect(quip()).toBe(first);
    act(() => {
      vi.advanceTimersByTime(QUIP_REDUCED_MS - QUIP_MS);
    });
    expect(quip()).not.toBe(first);
  });
});
