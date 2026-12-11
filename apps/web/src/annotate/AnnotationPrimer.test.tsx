import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { messages } from "../i18n/index.ts";
import { AnnotationPrimer, PrimerDialog } from "./AnnotationPrimer.tsx";

afterEach(cleanup);

const KEYS = { magnetic: "Alt+G", next: "N" };

function renderDialog(others: boolean) {
  const onFinish = vi.fn();
  render(
    <IntlProvider locale="en" messages={messages}>
      <PrimerDialog others={others} submits keys={KEYS} onFinish={onFinish} />
    </IntlProvider>,
  );
  return onFinish;
}

describe("the first-time guide to fixing outlines", () => {
  it("cannot be closed or skipped: only its last step ends it", async () => {
    const onFinish = renderDialog(true);
    const user = userEvent.setup();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText(/cannot be skipped/)).toBeTruthy();
    expect(screen.getByText("Step 1 of 5")).toBeTruthy();
    // No close button; Escape leaves it open.
    expect(screen.queryByRole("button", { name: /close/i })).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    const titles: string[] = [];
    for (let step = 0; step < 4; step++) {
      titles.push(screen.getByRole("heading").textContent ?? "");
      await user.click(screen.getByRole("button", { name: "Next" }));
    }
    titles.push(screen.getByRole("heading").textContent ?? "");
    expect(titles).toEqual([
      expect.stringContaining("Select an outline"),
      expect.stringContaining("Redraw a wrong stretch"),
      expect.stringContaining("Move a corner"),
      expect.stringContaining("Others' work"),
      expect.stringContaining("When the image is right"),
    ]);
    expect(screen.getByText(/Next item \(N\) submits it/)).toBeTruthy();
    expect(onFinish).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Start annotating" }));
    expect(onFinish).toHaveBeenCalledOnce();
  });

  it("leaves out others' work where no task has it", () => {
    renderDialog(false);
    expect(screen.getByText("Step 1 of 4")).toBeTruthy();
  });

  it("shows nothing until the account's guide state says it is due", () => {
    render(
      <IntlProvider locale="en" messages={messages}>
        <AnnotationPrimer others submits keys={KEYS} />
      </IntlProvider>,
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
