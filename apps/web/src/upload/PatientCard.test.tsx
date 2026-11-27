import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ScannedSeries } from "@yggdrasil/plugin-api";
import type { ManifestModality } from "@yggdrasil/specs";
import { useState } from "react";
import { IntlProvider } from "react-intl";
import { afterEach, expect, it } from "vitest";
import { ProjectIndex } from "../data/projectIndex.ts";
import { messages } from "../i18n/index.ts";
import { PatientCard } from "./PatientCard.tsx";
import { type PlanPatient, planFromScan, planSeries } from "./plan.ts";

afterEach(cleanup);

const scanned = (key: string, label: string, files: number, flagged = false): ScannedSeries => ({
  key,
  patient: "MRN-1",
  study: "S1",
  modality: "ct",
  entries: ["ct"],
  format: "dicom",
  assets: Array.from({ length: files }, (_, i) => [i]),
  bytes: 10,
  label,
  riskFlags: flagged ? [{ code: "burned-in" } as never] : [],
});

const entries = new Map<string, ManifestModality>([
  ["ct", { id: "ct", plugin: "ygg.volume@1", name: "CT", formats: ["dicom"] } as never],
]);

function Row({ initial }: { initial: PlanPatient }) {
  const [patient, setPatient] = useState(initial);
  const [open, setOpen] = useState(false);
  return (
    <IntlProvider locale="en" messages={messages}>
      <PatientCard
        patient={patient}
        index={new ProjectIndex()}
        entries={entries}
        structure={undefined}
        form={[]}
        problems={[]}
        open={open}
        onOpenChange={setOpen}
        onChange={(update) => setPatient(update)}
        onRemove={() => {}}
      />
    </IntlProvider>
  );
}

it("shows a patient as one row that opens to its series", async () => {
  const [patient] = planFromScan([
    planSeries("ygg.volume@1", scanned("a", "CT", 3)),
    planSeries("ygg.volume@1", scanned("b", "AX T1", 2, true)),
  ]);
  if (!patient) throw new Error("no patient");
  render(<Row initial={{ ...patient, pseudonym: "P-1" }} />);
  // The row: the real ID, the pseudonym (named though its label is visually hidden), counts.
  expect(screen.getByText("Real ID from files: MRN-1")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Pseudonym" })).toBeTruthy();
  expect(screen.getByText("2 series · 5 files")).toBeTruthy();
  // A flagged series asks for nothing on the row (owner decision, 27 November 2026).
  expect(screen.queryByText(/to check/)).toBeNull();
  expect(screen.queryByText(/3 files/)).toBeNull();

  await userEvent.setup().click(screen.getByRole("button", { name: "Studies and form of P-1" }));
  // A series named after its modality says the name once.
  expect(screen.getByText("CT · 3 files")).toBeTruthy();
  expect(screen.getByText("AX T1 · CT · 2 files")).toBeTruthy();
  expect(screen.queryByText("Study 1")?.className).toContain("sr-only");
});
