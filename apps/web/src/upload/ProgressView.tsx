/** The upload's progress: each patient, and each of its series with its state and progress. */
import { ProgressBar } from "@yggdrasil/ui";
import { TransferError } from "@yggdrasil/upload/retry";
import { useRef } from "react";
import { defineMessage, defineMessages, type IntlShape, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import { errorMessage } from "../errors.ts";
import { hasSeries, included, type PlanPatient } from "./plan.ts";
import type { PatientState, SeriesProgress, SeriesState } from "./run.ts";

const states = defineMessages<SeriesState | PatientState>({
  waiting: { id: "upload.state.waiting", defaultMessage: "Waiting" },
  preparing: { id: "upload.state.preparing", defaultMessage: "De-identifying" },
  uploading: { id: "upload.state.uploading", defaultMessage: "Encrypting and uploading" },
  writing: { id: "upload.state.writing", defaultMessage: "Saving" },
  done: { id: "upload.state.done", defaultMessage: "Done" },
  failed: { id: "upload.state.failed", defaultMessage: "Failed" },
});

const messages = defineMessages({
  quota: {
    id: "upload.error.quota",
    defaultMessage: "Storage quota full.",
  },
  patientForm: { id: "upload.patientForm", defaultMessage: "Patient and clinical form" },
  overall: { id: "upload.overall", defaultMessage: "All files" },
});

const storageMessage = defineMessage<{ status: number }>({
  id: "upload.error.storage",
  defaultMessage: "Storage refused (HTTP {status}).",
});
const remainingMessage = defineMessage<{ minutes: number; rate: number }>({
  id: "upload.remaining",
  defaultMessage:
    "{minutes, plural, =0 {Under a minute left} one {About # minute left} other {About # minutes left}} · {rate, number} files/min",
});

/** How long the files left take at the pace of this page's run so far (5 s and 1 file on). */
export function remaining(
  start: { at: number; done: number },
  now: number,
  done: number,
  total: number,
): { minutes: number; rate: number } | null {
  const elapsed = now - start.at;
  const sent = done - start.done;
  if (elapsed < 5_000 || sent <= 0 || done >= total) return null;
  const perMs = sent / elapsed;
  return {
    minutes: Math.floor((total - done) / perMs / 60_000),
    rate: Math.round(perMs * 60_000),
  };
}

const assetsMessage = defineMessage<{ complete: number; assets: number }>({
  id: "upload.assets",
  defaultMessage: "{complete} of {assets, plural, one {# file} other {# files}}",
});

export function uploadError(intl: IntlShape, error: unknown): string {
  if (error instanceof ApiError && error.slug === "quota-exceeded") {
    return intl.formatMessage(messages.quota);
  }
  if (error instanceof TransferError) {
    return intl.formatMessage(storageMessage, { status: error.status });
  }
  return errorMessage(intl, error);
}

export interface ProgressViewProps {
  readonly patients: readonly PlanPatient[];
  readonly series: ReadonlyMap<string, SeriesProgress>;
  readonly patientStates: ReadonlyMap<string, { state: PatientState; error?: unknown }>;
  /**
   * Assets of a series already complete before this page's run reported on it (a kept upload
   * after a reload), so a stopped upload shows how far it got.
   */
  readonly completed?: (seriesKey: string) => number;
  /** The upload is running: the time left and the pace show. */
  readonly running?: boolean;
}

export function ProgressView({
  patients,
  series,
  patientStates,
  completed,
  running = false,
}: ProgressViewProps) {
  const intl = useIntl();
  const all = patients.flatMap((patient) => patient.studies.flatMap(included));
  const completeOf = (key: string) => series.get(key)?.complete ?? completed?.(key) ?? 0;
  const total = all.reduce(
    (sum, { key, scanned }) => sum + (series.get(key)?.assets ?? scanned.assets.length),
    0,
  );
  const done = all.reduce((sum, { key }) => sum + completeOf(key), 0);
  // The pace counts from when this page saw the run start (a resumed upload's earlier files
  // went at another time).
  const start = useRef<{ at: number; done: number } | null>(null);
  if (!running) start.current = null;
  else start.current ??= { at: Date.now(), done };
  const left = start.current && remaining(start.current, Date.now(), done, total);
  return (
    <div className="flex flex-col gap-4">
      {total > 0 && (
        <ProgressBar
          label={intl.formatMessage(messages.overall)}
          value={done}
          maxValue={total}
          valueLabel={intl.formatMessage(assetsMessage, { complete: done, assets: total })}
          showValue
          data-guide="upload-progress-overall"
        />
      )}
      {left && (
        <p className="text-xs text-fg-muted tabular-nums" data-guide="upload-remaining">
          {intl.formatMessage(remainingMessage, left)}
        </p>
      )}
      <ol className="flex flex-col gap-4" data-guide="upload-progress">
        {patients.map((patient) => {
          const own = patientStates.get(patient.key);
          return (
            <li
              key={patient.key}
              className="flex flex-col gap-2"
              data-guide="upload-progress-patient"
            >
              <h3 className="font-mono text-sm font-semibold">{patient.pseudonym.trim()}</h3>
              {hasSeries(patient) && own?.error !== undefined && (
                <span role="alert" className="text-xs text-error-fg">
                  {uploadError(intl, own.error)}
                </span>
              )}
              <ul className="flex flex-col gap-2 ps-3">
                {!hasSeries(patient) && (
                  <li className="flex flex-col gap-1 text-sm" data-guide="upload-progress-form">
                    <span>
                      {intl.formatMessage(messages.patientForm)}:{" "}
                      <span data-state={own?.state ?? "waiting"}>
                        {intl.formatMessage(states[own?.state ?? "waiting"])}
                      </span>
                    </span>
                    {own?.error !== undefined && (
                      <span role="alert" className="text-xs text-error-fg">
                        {uploadError(intl, own.error)}
                      </span>
                    )}
                  </li>
                )}
                {patient.studies.flatMap((study) =>
                  included(study).map(({ key, scanned }) => {
                    const progress = series.get(key);
                    const state = progress?.state ?? "waiting";
                    return (
                      <li
                        key={key}
                        className="flex flex-col gap-1"
                        data-guide="upload-progress-series"
                        data-state={state}
                      >
                        <ProgressBar
                          label={scanned.label}
                          value={Math.round(
                            (progress?.fraction ??
                              completeOf(key) / Math.max(1, scanned.assets.length)) * 100,
                          )}
                          valueLabel={`${intl.formatMessage(states[state])} · ${intl.formatMessage(
                            assetsMessage,
                            {
                              complete: completeOf(key),
                              assets: progress?.assets ?? scanned.assets.length,
                            },
                          )}`}
                          showValue
                        />
                        {progress?.error !== undefined && (
                          <span role="alert" className="text-xs text-error-fg">
                            {uploadError(intl, progress.error)}
                          </span>
                        )}
                      </li>
                    );
                  }),
                )}
              </ul>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
