import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ScannedSeries } from "@yggdrasil/plugin-api";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, test } from "vitest";
import { messages } from "../i18n/index.ts";
import { type PlanPatient, planFromScan, planSeries } from "./plan.ts";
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

describe("confirming the rest at once (receipt 1.2)", () => {
  test("confirms the remaining flagged series as attested, a hand tick undoing it", async () => {
    let patients: PlanPatient[] = planFromScan([
      planSeries("ygg.photo@1", scanned("a", ["photo"])),
      planSeries("ygg.photo@1", scanned("b", ["photo"])),
      planSeries("ygg.photo@1", scanned("c", ["photo"])),
      planSeries("ygg.photo@1", scanned("d", ["photo"])),
      planSeries("ygg.photo@1", scanned("e", [])),
    ]).map((patient) => ({
      ...patient,
      pseudonym: "P-1",
      studies: patient.studies.map((study) => ({
        ...study,
        series: study.series.map((series) =>
          // a: checked by hand already; d: left out.
          series.scanned.key === "a"
            ? { ...series, confirmed: true }
            : series.scanned.key === "d"
              ? { ...series, excluded: true }
              : series,
        ),
      })),
    }));
    const view = () => (
      <IntlProvider locale="en" messages={messages}>
        <ReviewView
          patients={patients}
          reviews={new Map()}
          entries={new Map()}
          structure={undefined}
          showProblems={false}
          onChange={(key, update) => {
            patients = patients.map((patient) => (patient.key === key ? update(patient) : patient));
            rerender(view());
          }}
        />
      </IntlProvider>
    );
    const { rerender } = render(view());
    const byKey = (key: string) =>
      patients[0]?.studies[0]?.series.find((series) => series.scanned.key === key);
    expect(screen.getByText("Pixels checked: 1 of 3")).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Confirm the rest…" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("2 series may show identifying text");
    await userEvent.click(screen.getByRole("button", { name: "Confirm 2 series" }));
    expect(byKey("a")).toMatchObject({ confirmed: true });
    expect(byKey("a")?.attested).toBeUndefined();
    expect(byKey("b")).toMatchObject({ confirmed: true, attested: true });
    expect(byKey("c")).toMatchObject({ confirmed: true, attested: true });
    expect(byKey("d")).toMatchObject({ confirmed: false, excluded: true });
    expect(byKey("e")?.attested).toBeUndefined();
    expect(screen.getByText("Pixels checked: 3 of 3")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Confirm the rest…" })).toBeNull();
    // Unticked and ticked again by hand: a check on this page.
    const tick = () =>
      document.querySelector<HTMLInputElement>(
        '[data-key$=" b"] [data-guide="upload-review-confirm"] input',
      ) as HTMLInputElement;
    await userEvent.click(tick());
    await userEvent.click(tick());
    expect(byKey("b")).toMatchObject({ confirmed: true, attested: false });
  });
});
