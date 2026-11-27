/**
 * The upload's progress as a summary (owner, 27 Nov 2026): every file, the files and patients
 * left, the pace, one bar per modality entry, and only the series and patients that failed. A
 * row per patient and series made an upload of a thousand patients too heavy for the browser.
 */

import type { ManifestModality } from "@yggdrasil/specs";
import { ProgressBar } from "@yggdrasil/ui";
import { TransferError } from "@yggdrasil/upload/retry";
import { useRef } from "react";
import { defineMessage, defineMessages, type IntlShape, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import { errorMessage } from "../errors.ts";
import { hasSeries, included, type PlanPatient } from "./plan.ts";
import type { PatientState, SeriesProgress, SeriesState } from "./run.ts";
import { assignmentName } from "./StudyAssignment.tsx";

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
  byModality: { id: "upload.byModality", defaultMessage: "By modality" },
  failures: { id: "upload.failures", defaultMessage: "Failed" },
});

const countsMessage = defineMessage<{
  left: number;
  patientsDone: number;
  patients: number;
  failed: number;
}>({
  id: "upload.counts",
  defaultMessage:
    "{left, plural, =0 {No files left} one {# file left} other {# files left}} · {patientsDone} of {patients, plural, one {# patient} other {# patients}} done{failed, plural, =0 {} other { · # failed}}",
});

const moreFailuresMessage = defineMessage<{ count: number }>({
  id: "upload.moreFailures",
  defaultMessage: "{count, number} more: resume to retry them.",
});

/** Failed rows listed at most; a resume retries them all. */
const SHOWN_FAILURES = 20;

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
  /** The project's modality entries, by ID, to name the bars. */
  readonly entries: ReadonlyMap<string, ManifestModality>;
  /**
   * Assets of a series already complete before this page's run reported on it (a kept upload
   * after a reload), so a stopped upload shows how far it got.
   */
  readonly completed?: (seriesKey: string) => number;
  /** The upload is running: the time left and the pace show. */
  readonly running?: boolean;
}

interface Failure {
  readonly key: string;
  readonly label: string;
  readonly state: SeriesState | PatientState;
  readonly error: unknown;
  readonly guide: "upload-progress-series" | "upload-progress-form";
}

export function ProgressView({
  patients,
  series,
  patientStates,
  entries,
  completed,
  running = false,
}: ProgressViewProps) {
  const intl = useIntl();
  const completeOf = (key: string) => series.get(key)?.complete ?? completed?.(key) ?? 0;
  const byEntry = new Map<string, { done: number; total: number }>();
  const failures: Failure[] = [];
  let done = 0;
  let total = 0;
  let patientsDone = 0;
  for (const patient of patients) {
    const own = patientStates.get(patient.key);
    // A patient is done once its files are (or, without files, once its record is written).
    let finished = hasSeries(patient) || own?.state === "done";
    if (!hasSeries(patient) && own?.error !== undefined) {
      failures.push({
        key: patient.key,
        label: `${patient.pseudonym.trim()} · ${intl.formatMessage(messages.patientForm)}`,
        state: own.state,
        error: own.error,
        guide: "upload-progress-form",
      });
    }
    for (const study of patient.studies) {
      for (const { key, modality, scanned } of included(study)) {
        const progress = series.get(key);
        const assets = progress?.assets ?? scanned.assets.length;
        const complete = completeOf(key);
        done += complete;
        total += assets;
        const bar = byEntry.get(modality) ?? { done: 0, total: 0 };
        byEntry.set(modality, { done: bar.done + complete, total: bar.total + assets });
        if (complete < assets) finished = false;
        if (progress?.state === "failed" || progress?.error !== undefined) {
          failures.push({
            key,
            label: `${patient.pseudonym.trim()} · ${scanned.label}`,
            state: progress.state,
            error: progress.error,
            guide: "upload-progress-series",
          });
        }
      }
    }
    if (hasSeries(patient) && own?.error !== undefined) {
      failures.push({
        key: patient.key,
        label: patient.pseudonym.trim(),
        state: own.state,
        error: own.error,
        guide: "upload-progress-form",
      });
      finished = false;
    }
    if (finished) patientsDone += 1;
  }
  // The pace counts from when this page saw the run start (a resumed upload's earlier files
  // went at another time).
  const start = useRef<{ at: number; done: number } | null>(null);
  if (!running) start.current = null;
  else start.current ??= { at: Date.now(), done };
  const left = start.current && remaining(start.current, Date.now(), done, total);
  return (
    <div className="flex flex-col gap-4" data-guide="upload-progress">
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
      <p className="text-sm tabular-nums" data-guide="upload-progress-counts">
        {intl.formatMessage(countsMessage, {
          left: total - done,
          patientsDone,
          patients: patients.length,
          failed: failures.length,
        })}
      </p>
      {left && (
        <p className="text-xs text-fg-muted tabular-nums" data-guide="upload-remaining">
          {intl.formatMessage(remainingMessage, left)}
        </p>
      )}
      {byEntry.size > 1 && (
        <section
          className="flex flex-col gap-2"
          aria-label={intl.formatMessage(messages.byModality)}
        >
          <h3 className="text-sm font-medium">{intl.formatMessage(messages.byModality)}</h3>
          {[...byEntry].map(([modality, bar]) => (
            <ProgressBar
              key={modality}
              label={assignmentName(entries, modality)}
              value={bar.done}
              maxValue={Math.max(1, bar.total)}
              valueLabel={intl.formatMessage(assetsMessage, {
                complete: bar.done,
                assets: bar.total,
              })}
              showValue
              data-guide="upload-progress-modality"
            />
          ))}
        </section>
      )}
      {failures.length > 0 && (
        <section className="flex flex-col gap-2" aria-label={intl.formatMessage(messages.failures)}>
          <h3 className="text-sm font-medium text-error-fg">
            {intl.formatMessage(messages.failures)}
          </h3>
          <ul className="flex flex-col gap-1 text-sm">
            {failures.slice(0, SHOWN_FAILURES).map((failure) => (
              <li
                key={`${failure.guide} ${failure.key}`}
                className="flex flex-col"
                data-guide={failure.guide}
                data-state={failure.state}
              >
                <span>
                  {failure.label}: {intl.formatMessage(states[failure.state])}
                </span>
                <span role="alert" className="text-xs text-error-fg">
                  {uploadError(intl, failure.error)}
                </span>
              </li>
            ))}
          </ul>
          {failures.length > SHOWN_FAILURES && (
            <p className="text-xs text-fg-muted">
              {intl.formatMessage(moreFailuresMessage, {
                count: failures.length - SHOWN_FAILURES,
              })}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
