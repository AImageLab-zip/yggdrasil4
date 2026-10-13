import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PixelMask, PixelPreview } from "@yggdrasil/plugin-api";
import { useState } from "react";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { messages } from "../i18n/index.ts";
import { PixelTools } from "./PixelTools.tsx";
import {
  clipped,
  greyForOcr,
  MAX_MASKS,
  masksOfWords,
  pgm,
  type TextBox,
  withMasks,
  wordsOfTsv,
} from "./pixels.ts";

// WP-93: the review's pixel tools. OCR's words become highlights, then masks over each line; the
// masks are the plan's, and pixels and text stay in the page.

afterEach(() => {
  cleanup();
});

const TSV = [
  "1\t1\t0\t0\t0\t0\t0\t0\t320\t117\t-1\t",
  "4\t1\t1\t1\t1\t0\t8\t8\t312\t21\t-1\t",
  "5\t1\t1\t1\t1\t1\t8\t8\t84\t21\t74.5\tROSSI",
  "5\t1\t1\t1\t1\t2\t116\t8\t87\t21\t90.3\tMARIA",
  "5\t1\t1\t1\t1\t3\t227\t8\t93\t21\t20.1\t14583,",
  "5\t1\t2\t1\t1\t1\t30\t90\t10\t12\t88\t.",
  "5\t1\t3\t1\t1\t1\t200\t100\t30\t14\t65\t2026",
].join("\n");

describe("OCR words and masks", () => {
  it("reads confident words of Tesseract's TSV, scaled back", () => {
    const words = wordsOfTsv(TSV);
    expect(words.map(({ text }) => text)).toEqual(["ROSSI", "MARIA", "2026"]);
    expect(words[0]).toEqual({
      x: 8,
      y: 8,
      width: 84,
      height: 21,
      confidence: 74.5,
      text: "ROSSI",
      line: "1.1.1.1",
    });
    expect(wordsOfTsv(TSV, 2)[1]).toMatchObject({ x: 232, y: 16, width: 174, height: 42 });
  });

  it("masks each line once, padded and clipped", () => {
    const masks = masksOfWords(wordsOfTsv(TSV), 220, 110);
    expect(masks).toEqual([
      { x: 6, y: 6, width: 199, height: 25 },
      { x: 198, y: 98, width: 22, height: 12 },
    ]);
    expect(clipped({ x: 300, y: 0, width: 5, height: 5 }, 220, 110)).toBeUndefined();
  });

  it("adds masks without repeats, at most the limit", () => {
    const one = { x: 1, y: 2, width: 3, height: 4 };
    expect(withMasks([one], [one, { ...one, x: 2 }])).toHaveLength(2);
    const many = Array.from({ length: 70 }, (_, x) => ({ x, y: 0, width: 1, height: 1 }));
    expect(withMasks([], many)).toHaveLength(MAX_MASKS);
  });

  it("reduces large pictures to grey for OCR", () => {
    const rgba = new Uint8Array(4 * 4 * 4).fill(255);
    const { grey, width, height, scale } = greyForOcr(rgba, 4, 4, 2);
    expect([width, height, scale]).toEqual([2, 2, 2]);
    expect(Array.from(grey)).toEqual([255, 255, 255, 255]);
    expect(new TextDecoder().decode(pgm(grey, 2, 2).subarray(0, 11))).toBe("P5\n2 2\n255\n");
  });
});

const preview = (maskProblem?: PixelPreview["maskProblem"]): PixelPreview => ({
  width: 220,
  height: 110,
  rgba: new ArrayBuffer(220 * 110 * 4),
  ...(maskProblem ? { maskProblem } : {}),
});

function Harness({
  problem,
  findText,
  onMasks,
}: {
  problem?: PixelPreview["maskProblem"];
  findText: (preview: PixelPreview) => Promise<TextBox[]>;
  onMasks: (masks: readonly PixelMask[]) => void;
}) {
  const [masks, setMasks] = useState<readonly PixelMask[]>([]);
  return (
    <IntlProvider locale="en" messages={messages}>
      <PixelTools
        images={2}
        masks={masks}
        onMasks={(next) => {
          setMasks(next);
          onMasks(next);
        }}
        preview={async () => preview(problem)}
        findText={findText}
      />
    </IntlProvider>
  );
}

describe("PixelTools", () => {
  it("highlights the text found and masks it", async () => {
    const user = userEvent.setup();
    const onMasks = vi.fn();
    const findText = vi.fn(async () => wordsOfTsv(TSV));
    const { container } = render(<Harness findText={findText} onMasks={onMasks} />);
    await user.click(screen.getByText("Check pixels: find text and mask it"));
    await user.click(await screen.findByRole("button", { name: "Find text" }));
    await waitFor(() =>
      expect(container.querySelector('[data-guide="pixels-ocr"]')?.getAttribute("data-count")).toBe(
        "3",
      ),
    );
    expect(screen.getByText(/Text found in 3 places/)).toBeTruthy();
    expect(container.querySelectorAll('[data-guide="pixels-text-box"]')).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: "Mask the text found" }));
    expect(onMasks).toHaveBeenLastCalledWith([
      { x: 6, y: 6, width: 199, height: 25 },
      { x: 198, y: 98, width: 22, height: 12 },
    ]);
    expect(container.querySelectorAll('[data-guide="pixels-mask-rect"]')).toHaveLength(2);
    await user.click(screen.getAllByRole("button", { name: "Remove this mask" })[0] as Element);
    expect(onMasks).toHaveBeenLastCalledWith([{ x: 198, y: 98, width: 22, height: 12 }]);
    await user.click(screen.getByRole("button", { name: "Add a mask" }));
    expect(onMasks).toHaveBeenLastCalledWith([
      { x: 198, y: 98, width: 22, height: 12 },
      { x: 0, y: 0, width: 220, height: 11 },
    ]);
  });

  it("says why compressed pixels take no masks", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <Harness problem="compressed" findText={async () => []} onMasks={() => {}} />,
    );
    await user.click(screen.getByText("Check pixels: find text and mask it"));
    await screen.findByRole("button", { name: "Find text" });
    expect(screen.queryByRole("button", { name: "Add a mask" })).toBeNull();
    expect(
      container.querySelector('[data-guide="pixels-mask-problem"]')?.getAttribute("data-problem"),
    ).toBe("compressed");
  });
});
