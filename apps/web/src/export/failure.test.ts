import { describe, expect, it } from "vitest";
import type { PatientEntry, SeriesEntry, StudyEntry } from "../data/projectIndex.ts";
import { namedIn } from "./failure.ts";

const PATIENT = "01a1f38d-0000-7000-8000-000000000001";
const STUDY = "01a1f38f-0dd3-7569-a270-12b09c7d6fcb";
const SERIES = "01a1f398-1047-7ee5-9ae9-5205b9245e02";

const index = {
  patients: new Map([[PATIENT, { id: PATIENT, meta: { pseudonym: "CT-0001" } } as PatientEntry]]),
  studies: new Map([[STUDY, { id: STUDY, patientId: PATIENT } as StudyEntry]]),
  series: new Map([
    [
      SERIES,
      { id: SERIES, studyId: STUDY, modality: "ct", meta: { description: "Projection" } },
    ] as [string, SeriesEntry],
  ]),
};

describe("namedIn", () => {
  it("names the series a worker's text gives by ID, once, by pseudonym", () => {
    const text = `the metadata of series ${SERIES} could not be opened with the granted key (wrong key, or not stored under parent ${STUDY}: authentication-failed)`;
    expect(namedIn(index, text)).toEqual(["CT-0001 › Projection"]);
  });

  it("names a study by its patient and leaves unknown IDs out", () => {
    expect(namedIn(index, `study ${STUDY} and 01a1f38d-ffff-7000-8000-00000000ffff`)).toEqual([
      "CT-0001",
    ]);
    expect(namedIn(index, "no identifier here")).toEqual([]);
  });
});
