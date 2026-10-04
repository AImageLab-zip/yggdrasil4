import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import {
  Checkbox,
  CheckboxGroup,
  NumberField,
  Radio,
  RadioGroup,
  TextArea,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from "../src/index.ts";
import { expectNoAxeViolations } from "./axe.ts";

describe("required marker", () => {
  test("is shown but hidden from screen readers, which hear that the input is required", () => {
    render(<TextField label="Email" isRequired />);
    const input = screen.getByRole("textbox", { name: "Email" });
    expect(input).toHaveProperty("required", true);
    expect(screen.getByText("*").getAttribute("aria-hidden")).toBe("true");
  });
});

describe("RadioGroup", () => {
  test("labels, describes, selects with arrow keys and shows errors", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <RadioGroup
        label="Grade"
        description="WHO grade."
        isRequired
        isInvalid
        errorMessage="Choose a grade."
        onChange={onChange}
        data-guide="grade"
      >
        <Radio value="low">Low</Radio>
        <Radio value="high">High</Radio>
      </RadioGroup>,
    );
    const group = screen.getByRole("radiogroup", { name: "Grade" });
    expect(group.getAttribute("data-guide")).toBe("grade");
    expect(screen.getByText("Choose a grade.")).toBeTruthy();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Low" }));
    await user.keyboard("{ArrowDown}");
    expect(onChange).toHaveBeenLastCalledWith("high");
    await expectNoAxeViolations();
  });
});

describe("CheckboxGroup", () => {
  test("toggles values with Space", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <CheckboxGroup label="Symptoms" description="Any that apply." onChange={onChange}>
        <Checkbox value="cough">Cough</Checkbox>
        <Checkbox value="fever">Fever</Checkbox>
      </CheckboxGroup>,
    );
    expect(screen.getByRole("group", { name: "Symptoms" })).toBeTruthy();
    await user.tab();
    await user.tab();
    await user.keyboard(" ");
    expect(onChange).toHaveBeenLastCalledWith(["fever"]);
    await expectNoAxeViolations();
  });
});

describe("ToggleButtonGroup", () => {
  test("is a labelled radio group in single mode: arrows move, Space selects and clears", async () => {
    const user = userEvent.setup();
    const onSelectionChange = vi.fn();
    render(
      <ToggleButtonGroup
        label="Quality"
        description="Image quality."
        errorMessage="Rate the quality."
        isRequired
        selectionMode="single"
        onSelectionChange={onSelectionChange}
        data-guide="quality"
      >
        <ToggleButton id="poor">Poor</ToggleButton>
        <ToggleButton id="good">Good</ToggleButton>
      </ToggleButtonGroup>,
    );
    const group = screen.getByRole("radiogroup", { name: "Quality" });
    expect(group.getAttribute("aria-describedby")?.split(" ")).toHaveLength(2);
    expect(document.querySelector("[data-guide=quality]")).toBeTruthy();
    await user.tab();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Good" }));
    await user.keyboard(" ");
    expect([...(onSelectionChange.mock.calls.at(-1)?.[0] ?? [])]).toEqual(["good"]);
    await user.keyboard(" ");
    expect([...(onSelectionChange.mock.calls.at(-1)?.[0] ?? [])]).toEqual([]);
    await expectNoAxeViolations();
  });
});

describe("NumberField", () => {
  test("steps with arrow keys, shows the unit and clears to NaN", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <NumberField label="Diameter" unit="mm" minValue={0} defaultValue={4} onChange={onChange} />,
    );
    const input = screen.getByRole("textbox", { name: "Diameter" });
    expect(screen.getByText("mm")).toBeTruthy();
    expect(screen.getByRole("button", { name: /increase/i })).toBeTruthy();
    await user.click(input);
    await user.keyboard("{ArrowUp}");
    expect(onChange).toHaveBeenLastCalledWith(5);
    await user.clear(input);
    await user.tab();
    expect(onChange.mock.calls.at(-1)?.[0]).toBeNaN();
    await expectNoAxeViolations();
  });
});

describe("TextArea", () => {
  test("is a multi-line text field", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<TextArea label="Notes" description="Free text." onChange={onChange} />);
    const area = screen.getByRole("textbox", { name: "Notes" });
    expect(area.tagName).toBe("TEXTAREA");
    await user.type(area, "a{Enter}b");
    expect(onChange).toHaveBeenLastCalledWith("a\nb");
    await expectNoAxeViolations();
  });
});
