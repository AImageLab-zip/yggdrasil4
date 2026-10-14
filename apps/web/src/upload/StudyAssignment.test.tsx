import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ScannedSeries } from "@yggdrasil/plugin-api";
import type { ManifestModality } from "@yggdrasil/specs";
import { useState } from "react";
import { IntlProvider } from "react-intl";
import { afterEach, expect, it } from "vitest";
import { messages } from "../i18n/index.ts";
import { type PlanPatient, planFromScan, planSeries } from "./plan.ts";
import { StudyAssignment } from "./StudyAssignment.tsx";

afterEach(cleanup);

const scanned = (key: string, study: string, files: number[]): ScannedSeries => ({
  key,
  patient: "MRN-1",
  study,
  modality: "mri",
  entries: ["mri"],
  format: "dicom",
  assets: files.map((file) => [file]),
  bytes: 10,
  label: key,
  riskFlags: [],
});

const entries = new Map<string, ManifestModality>([
  ["mri", { id: "mri", plugin: "ygg.volume@1", name: "MRI", formats: ["dicom"] } as never],
]);

function Patient({ initial }: { initial: PlanPatient }) {
  const [patient, setPatient] = useState(initial);
  return (
    <>
      {patient.studies.map((study, i) => (
        <section key={study.key} aria-label={`Study ${i + 1}`}>
          <StudyAssignment
            study={study}
            n={i + 1}
            entries={entries}
            structure={undefined}
            onChange={(update) =>
              setPatient((current) => ({
                ...current,
                studies: current.studies.map((s) => (s.key === study.key ? update(s) : s)),
              }))
            }
            patient={patient}
            onPatientChange={setPatient}
          />
        </section>
      ))}
    </>
  );
}

it("merges a series with one of another study of the patient (WP-106)", async () => {
  const [patient] = planFromScan([
    planSeries("ygg.volume@1", scanned("T1", "S1", [0, 1])),
    planSeries("ygg.volume@1", scanned("T1 PART2", "S2", [2, 3])),
  ]);
  if (!patient) throw new Error("no patient");
  render(
    <IntlProvider locale="en" messages={messages}>
      <Patient initial={patient} />
    </IntlProvider>,
  );
  const user = userEvent.setup();
  expect(screen.getAllByRole("region")).toHaveLength(2);
  const second = screen.getByRole("region", { name: "Study 2" });
  await user.click(within(second).getByRole("button", { name: "Merge" }));
  await user.click(await screen.findByRole("menuitem", { name: /^Study 1 · T1 · MRI · 2 files/ }));
  // One study left, holding the merged series.
  expect(screen.getAllByRole("region")).toHaveLength(1);
  expect(screen.getByText(/T1 PART2 · MRI · 4 files/)).toBeTruthy();
});
