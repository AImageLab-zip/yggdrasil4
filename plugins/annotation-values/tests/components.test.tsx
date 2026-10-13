import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderEditor, renderInput } from "@yggdrasil/plugin-api/testing";
import type { ValueTextBody } from "@yggdrasil/specs";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { describe, expect, test } from "vitest";
import { numberValue, textValue } from "../src/index.ts";

describe("number input", () => {
  test("types and steps a value in its unit, clamps to the bounds, clears to unanswered", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(
      numberValue,
      { unit: "a", minimum: 0, maximum: 120, integer: true },
      { required: true, errorMessage: "Enter the age." },
    );
    const input = screen.getByRole("textbox", { name: "Field" });
    expect(screen.getByText("a")).toBeTruthy();
    expect(screen.getByText("From 0 to 120. Whole numbers.")).toBeTruthy();
    expect(screen.getByText("Enter the age.")).toBeTruthy();
    await user.click(input);
    await user.keyboard("42{Enter}");
    expect(onChange).toHaveBeenLastCalledWith({ value: 42 });
    await user.keyboard("{ArrowUp}");
    expect(onChange).toHaveBeenLastCalledWith({ value: 43 });
    await user.clear(input);
    await user.keyboard("500{Enter}");
    expect(onChange).toHaveBeenLastCalledWith({ value: 120 });
    await user.clear(input);
    await user.tab();
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    await expectNoAxeViolations();
  });

  test("keeps fractions unless the task wants whole numbers", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(numberValue, {});
    await user.type(screen.getByRole("textbox", { name: "Field" }), "12.375{Enter}");
    expect(onChange).toHaveBeenLastCalledWith({ value: 12.375 });
  });
});

describe("number input as it is typed (WP-52)", () => {
  test("gives each typed number before the field commits, bounded, and keeps the text as typed", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(numberValue, { minimum: 0, maximum: 100 });
    const input = screen.getByRole("textbox", { name: "Field" }) as HTMLInputElement;
    await user.click(input);
    await user.keyboard("12.");
    expect(onChange).toHaveBeenLastCalledWith({ value: 12 });
    await user.keyboard("5");
    expect(onChange).toHaveBeenLastCalledWith({ value: 12.5 });
    expect(input.value).toBe("12.5");
    await user.clear(input);
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    await user.keyboard("250");
    expect(onChange).toHaveBeenLastCalledWith({ value: 100 });
  });
});

describe("text input", () => {
  test("one line by default; clearing leaves it unanswered", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(textValue, {});
    const input = screen.getByRole("textbox", { name: "Field" });
    expect(input.tagName).toBe("INPUT");
    await user.type(input, "ok");
    expect(onChange).toHaveBeenLastCalledWith({ text: "ok" });
    await user.clear(input);
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    await expectNoAxeViolations();
  });

  test("several lines up to the configured length", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(textValue, { multiline: true, maxLength: 5 }, { required: true });
    const area = screen.getByRole("textbox", { name: "Field" });
    expect(area.tagName).toBe("TEXTAREA");
    expect(screen.getByText("Up to 5 characters.")).toBeTruthy();
    await user.type(area, "ab{Enter}cdef");
    expect(onChange).toHaveBeenLastCalledWith({ text: "ab\ncd" });
    await expectNoAxeViolations();
  });
});

describe("dictated text (WP-92)", () => {
  test("keeps the recordings while the text is edited, and lists their assets", async () => {
    const user = userEvent.setup();
    const recording = {
      asset: "0192f0a1-7b1c-7cc2-9a3e-1d2f3a4b5c6d",
      mediaType: "audio/wav" as const,
      size: 32044,
      duration: 1,
    };
    const initial: ValueTextBody = { text: "Normal", recordings: [recording] };
    const onChange = renderInput(textValue, { voice: "transcript-and-audio" }, { initial });
    await user.type(screen.getByRole("textbox", { name: "Field" }), " study");
    expect(onChange).toHaveBeenLastCalledWith({ text: "Normal study", recordings: [recording] });
    expect(textValue.assets?.(initial)).toEqual([recording.asset]);
    expect(textValue.assets?.({ text: "typed" })).toEqual([]);
  });
});

describe("number editor", () => {
  test("sets and clears unit, bounds and whole numbers; empty fields leave the config", async () => {
    const user = userEvent.setup();
    const onChange = renderEditor(numberValue, {});
    await user.type(screen.getByRole("textbox", { name: "Unit" }), "mm");
    expect(onChange).toHaveBeenLastCalledWith({ unit: "mm" });
    await user.type(screen.getByRole("textbox", { name: "Minimum" }), "0{Enter}");
    expect(onChange).toHaveBeenLastCalledWith({ unit: "mm", minimum: 0 });
    // Keyboard: Tab (the steppers are not tab stops) to the maximum, then on to the checkbox.
    await user.tab();
    await user.keyboard("2.5");
    await user.tab();
    expect(onChange).toHaveBeenLastCalledWith({ unit: "mm", minimum: 0, maximum: 2.5 });
    await user.keyboard(" ");
    expect(onChange).toHaveBeenLastCalledWith({
      unit: "mm",
      minimum: 0,
      maximum: 2.5,
      integer: true,
    });
    await user.keyboard(" ");
    expect(onChange).toHaveBeenLastCalledWith({ unit: "mm", minimum: 0, maximum: 2.5 });
    await user.clear(screen.getByRole("textbox", { name: "Unit" }));
    expect(onChange).toHaveBeenLastCalledWith({ minimum: 0, maximum: 2.5 });
    await expectNoAxeViolations();
  });
});

describe("text editor", () => {
  test("toggles several lines and sets a maximum length", async () => {
    const user = userEvent.setup();
    const onChange = renderEditor(textValue, {});
    await user.tab();
    await user.keyboard(" ");
    expect(onChange).toHaveBeenLastCalledWith({ multiline: true });
    await user.type(screen.getByRole("textbox", { name: "Maximum length" }), "2000{Enter}");
    expect(onChange).toHaveBeenLastCalledWith({ multiline: true, maxLength: 2000 });
    await expectNoAxeViolations();
  });

  test("keeps readers' voices only when chosen, with a warning (WP-92)", async () => {
    const user = userEvent.setup();
    const onChange = renderEditor(textValue, {});
    expect(
      (screen.getByRole("radio", { name: "Keep the transcript only" }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(screen.queryByText(/voices are personal data/)).toBeNull();
    await user.click(screen.getByRole("radio", { name: "Keep the transcript and the recording" }));
    expect(onChange).toHaveBeenLastCalledWith({ voice: "transcript-and-audio" });
    expect(screen.getByText(/voices are personal data/)).toBeTruthy();
    await expectNoAxeViolations();
    await user.click(screen.getByRole("radio", { name: "Keep the transcript only" }));
    expect(onChange).toHaveBeenLastCalledWith({});
  });
});
