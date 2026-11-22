import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderEditor } from "@yggdrasil/plugin-api/testing";
import type { SegmentationLabelmapConfig } from "@yggdrasil/specs";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { describe, expect, test } from "vitest";
import { labelmap } from "../src/index.ts";

const labels = [
  { id: "core", name: "Core", color: "#E5484D" },
  { id: "edema", name: "Edema", color: "#FFB224" },
] as const;

const config = (extra: Partial<SegmentationLabelmapConfig> = {}) =>
  ({ labels: [...labels], ...extra }) as SegmentationLabelmapConfig;

describe("labelmap config editor", () => {
  test("needs every label by default and writes requiredLabels only when not all are", async () => {
    const user = userEvent.setup();
    const onChange = renderEditor(labelmap, config());
    const needed = () => screen.getAllByRole("checkbox", { name: "Needed for done" });
    expect(needed().map((box) => (box as HTMLInputElement).checked)).toEqual([true, true]);
    await expectNoAxeViolations();

    await user.click(needed()[1] as HTMLElement);
    expect(onChange).toHaveBeenLastCalledWith({ labels, requiredLabels: ["core"] });

    // A new label is needed; a renamed one keeps its choice.
    await user.click(screen.getByRole("button", { name: "Add label" }));
    expect(onChange.mock.lastCall?.[0].requiredLabels).toEqual(["core", "label-3"]);
    const id = screen.getAllByRole("textbox", { name: "ID" })[1] as HTMLElement;
    await user.clear(id);
    await user.type(id, "oedema");
    expect(onChange.mock.lastCall?.[0].requiredLabels).toEqual(["core", "label-3"]);

    // None needed: an empty list (a saved mask is done even when empty).
    await user.click(needed()[0] as HTMLElement);
    await user.click(needed()[2] as HTMLElement);
    expect(onChange.mock.lastCall?.[0].requiredLabels).toEqual([]);

    // All needed again: the property is left out.
    for (const box of needed()) await user.click(box);
    expect(onChange.mock.lastCall?.[0]).not.toHaveProperty("requiredLabels");
  });

  test("a removed label leaves the list", async () => {
    const user = userEvent.setup();
    const onChange = renderEditor(labelmap, config({ requiredLabels: ["edema"] }));
    expect(
      screen
        .getAllByRole("checkbox", { name: "Needed for done" })
        .map((box) => (box as HTMLInputElement).checked),
    ).toEqual([false, true]);
    await user.click(screen.getByRole("button", { name: "Remove Edema" }));
    expect(onChange).toHaveBeenLastCalledWith({ labels: [labels[0]], requiredLabels: [] });
  });

  test("writes paintOver and paintOverLocked only when on", async () => {
    const user = userEvent.setup();
    const onChange = renderEditor(labelmap, config());
    expect(screen.getByText(/put classes that overlap in separate tasks/)).toBeTruthy();
    const paintOver = screen.getByRole("checkbox", { name: "Paint over other classes by default" });
    expect((paintOver as HTMLInputElement).checked).toBe(false);
    await user.click(paintOver);
    expect(onChange).toHaveBeenLastCalledWith({ labels, paintOver: true });
    await user.click(screen.getByRole("checkbox", { name: "Readers cannot change it" }));
    expect(onChange).toHaveBeenLastCalledWith({ labels, paintOver: true, paintOverLocked: true });
    await user.click(paintOver);
    expect(onChange).toHaveBeenLastCalledWith({ labels, paintOverLocked: true });
  });
});
