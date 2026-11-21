import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ScannedSeries } from "@yggdrasil/plugin-api";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, test } from "vitest";
import { messages } from "../i18n/index.ts";
import { planFromScan, planSeries } from "./plan.ts";
import { ReviewView } from "./ReviewView.tsx";

afterEach(() => cleanup());

const scanned = (key: string, riskFlags: string[]): ScannedSeries => ({
  key,
  patient: "MRN-1",
  study: "s1",
  modality: "ct",
  entries: ["ct"],
  format: "png",
  assets: [[0]],
  bytes: 1,
  label: key,
  riskFlags,
});

describe("the pixel checks' queue (SETUP-31)", () => {
  test("counts the checks and brings the next one to the keyboard", async () => {
    Element.prototype.scrollIntoView = () => {};
    const patients = planFromScan([
      planSeries("ygg.photo@1", scanned("a", ["photo"])),
      planSeries("ygg.photo@1", scanned("b", [])),
      planSeries("ygg.photo@1", scanned("c", ["photo"])),
    ]).map((patient) => ({ ...patient, pseudonym: "P-1" }));
    render(
      <IntlProvider locale="en" messages={messages}>
        <ReviewView
          patients={patients}
          reviews={new Map()}
          entries={new Map()}
          structure={undefined}
          showProblems={false}
          onChange={() => {}}
        />
      </IntlProvider>,
    );
    expect(screen.getByText("Pixels checked: 0 of 2")).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Next to check" }));
    const first = document.querySelector(
      '[data-key$=" a"] [data-guide="upload-review-confirm"] input',
    );
    expect(document.activeElement).toBe(first);
    await userEvent.click(screen.getByRole("button", { name: "Next to check" }));
    const second = document.querySelector(
      '[data-key$=" c"] [data-guide="upload-review-confirm"] input',
    );
    expect(document.activeElement).toBe(second);
  });
});
