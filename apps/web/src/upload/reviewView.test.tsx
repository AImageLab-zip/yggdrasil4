import { cleanup, render, screen } from "@testing-library/react";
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

describe("the review's pixel flags (owner decision, 27 November 2026)", () => {
  test("shows a flagged series' flags without asking for a confirmation", () => {
    const patients = planFromScan([
      planSeries("ygg.photo@1", scanned("a", ["photo"])),
      planSeries("ygg.photo@1", scanned("b", [])),
    ]).map((patient) => ({ ...patient, pseudonym: "P-1" }));
    render(
      <IntlProvider locale="en" messages={messages}>
        <ReviewView
          patients={patients}
          reviews={new Map()}
          entries={new Map()}
          structure={undefined}
          onChange={() => {}}
        />
      </IntlProvider>,
    );
    expect(screen.getByText(/1 series with pixel flags/)).toBeDefined();
    expect(document.querySelectorAll('[data-guide="upload-review-flags"]')).toHaveLength(1);
    // Only "Leave this series out" per series: nothing to tick before the upload.
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(document.querySelector('[data-state="unconfirmed"]')).toBeNull();
  });
});
