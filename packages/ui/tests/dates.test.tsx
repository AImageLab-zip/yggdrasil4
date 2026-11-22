import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { I18nProvider } from "react-aria-components";
import { describe, expect, test, vi } from "vitest";
import { DateField } from "../src/index.ts";
import { expectNoAxeViolations } from "./axe.ts";

function segments(): string[] {
  return screen.getAllByRole("spinbutton").map((s) => s.getAttribute("data-type") ?? "");
}

describe("DateField", () => {
  test("follows the interface language's order: en-GB and it-IT put the day first", () => {
    for (const locale of ["en-GB", "it-IT"]) {
      const { unmount } = render(
        <I18nProvider locale={locale}>
          <DateField label="From" value="2026-11-07" onChange={() => {}} />
        </I18nProvider>,
      );
      expect(segments(), locale).toEqual(["day", "month", "year"]);
      expect(screen.getByRole("group", { name: "From" }).textContent).toMatch(/07.11.2026/);
      unmount();
    }
  });

  test("reads and writes native input values, to the minute on the 24-hour clock", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    function Start() {
      const [value, setValue] = useState("2026-11-07T18:30");
      return (
        <DateField
          label="Start"
          granularity="minute"
          value={value}
          onChange={(next) => {
            setValue(next);
            onChange(next);
          }}
          data-guide="start"
        />
      );
    }
    const { container } = render(
      <I18nProvider locale="it-IT">
        <Start />
      </I18nProvider>,
    );
    expect(segments()).toEqual(["day", "month", "year", "hour", "minute"]);
    await user.click(screen.getByRole("spinbutton", { name: /ora|hour/i }));
    await user.keyboard("09");
    expect(onChange).toHaveBeenLastCalledWith("2026-11-07T09:30");
    expect(container.querySelector('[data-guide="start"]')).not.toBeNull();
    await expectNoAxeViolations();
  });
});
