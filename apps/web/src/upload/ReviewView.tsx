/**
 * The review screen (spec §7 steps 4–5): per series, what de-identification removes from each
 * file and the pixel risk flags. A flagged series is uploaded only once the uploader confirms
 * they checked its pixels; any series can be left out.
 */
import type { AssetChange, AssetReview, PixelPreview } from "@yggdrasil/plugin-api";
import type { ManifestModality, Structure } from "@yggdrasil/specs";
import { Checkbox, cn } from "@yggdrasil/ui";
import { TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type IntlShape,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { errorMessage } from "../errors.ts";
import type { Duplicate } from "./duplicates.ts";
import { PixelTools } from "./PixelTools.tsx";
import type { TextBox } from "./pixels.ts";
import { included, type PlanPatient, type PlanSeries, type PlanStudy } from "./plan.ts";
import { assignmentName, MissingSeries, nameOf } from "./StudyAssignment.tsx";

/** A series' review: running in its ingest worker, done, or failed. */
export type SeriesReview =
  | { readonly state: "running" }
  | { readonly state: "done"; readonly assets: readonly AssetReview[] }
  | { readonly state: "failed"; readonly error: unknown };

const messages = defineMessages({
  running: { id: "upload.review.running", defaultMessage: "De-identifying…" },
  nothing: { id: "upload.review.nothing", defaultMessage: "Nothing to remove." },
  confirm: {
    id: "upload.review.confirm",
    defaultMessage: "I looked at the pixels: no name, date or face.",
  },
  confirmNeeded: {
    id: "upload.review.confirmNeeded",
    defaultMessage: "Confirm or exclude.",
  },
  exclude: { id: "upload.review.exclude", defaultMessage: "Leave this series out" },
  files: { id: "upload.review.files", defaultMessage: "Changes per file" },
  failed: { id: "upload.review.failed", defaultMessage: "Cannot be de-identified:" },
  cleaned: {
    id: "upload.review.cleaned",
    defaultMessage: "Remaining text. Check it names no one:",
  },
});

const actionMessages: Record<AssetChange["action"], MessageDescriptor> = defineMessages({
  X: { id: "upload.review.action.removed", defaultMessage: "Removed" },
  Z: { id: "upload.review.action.emptied", defaultMessage: "Emptied" },
  D: { id: "upload.review.action.dummy", defaultMessage: "Replaced with a dummy value" },
  C: { id: "upload.review.action.cleaned", defaultMessage: "Cleaned" },
  U: { id: "upload.review.action.uids", defaultMessage: "Replaced UIDs" },
  P: { id: "upload.review.action.pseudonym", defaultMessage: "Replaced by the pseudonym" },
});

const flagMessages: Record<string, MessageDescriptor> = defineMessages({
  "burned-in-annotation": {
    id: "upload.review.flag.burnedIn",
    defaultMessage: "Burned-in text reported.",
  },
  "recognizable-visual-features": {
    id: "upload.review.flag.recognizable",
    defaultMessage: "May show recognizable features (e.g. face).",
  },
  ultrasound: {
    id: "upload.review.flag.ultrasound",
    defaultMessage: "Ultrasound often has burned-in name and date.",
  },
  "secondary-capture": {
    id: "upload.review.flag.secondaryCapture",
    defaultMessage: "Screenshots often have burned-in text.",
  },
  radiograph: {
    id: "upload.review.flag.radiograph",
    defaultMessage: "X-rays often carry a burned-in name, date or marker in a corner.",
  },
  photo: {
    id: "upload.review.flag.photo",
    defaultMessage: "Photos may show faces or name tags.",
  },
  video: {
    id: "upload.review.flag.video",
    defaultMessage: "Videos may show faces or burned-in names. Sound removed.",
  },
  slide: {
    id: "upload.review.flag.slide",
    defaultMessage: "Labels removed, but text in the scanned area stays.",
  },
  surface: {
    id: "upload.review.flag.surface",
    defaultMessage:
      "Surface scans may show a face or skin marks. Names, comments and header removed.",
  },
});

const duplicateMessages = {
  copy: defineMessage<{ pseudonym: string }>({
    id: "upload.review.duplicate.copy",
    defaultMessage:
      "Already in the project as {pseudonym}: left out. Include it only to upload a second copy.",
  }),
  resume: defineMessage<{ pseudonym: string }>({
    id: "upload.review.duplicate.resume",
    defaultMessage: "Partly in {pseudonym} already: only the missing files are sent.",
  }),
  similar: defineMessage<{ pseudonym: string }>({
    id: "upload.review.duplicate.similar",
    defaultMessage:
      "{pseudonym} already has a series of this type with as many files. Check it is not the same.",
  }),
};

const verdictMessage = defineMessage<{
  files: number;
  series: number;
  pixels: number;
  text: number;
  failed: number;
}>({
  id: "upload.review.verdict",
  defaultMessage:
    "{files, plural, one {# file} other {# files}} in {series, plural, one {# series} other {# series}} · {pixels, plural, =0 {no pixel check needed} one {# series needs a pixel check} other {# series need a pixel check}} · {text, plural, =0 {no text left} one {# series with text left} other {# series with text left}}{failed, plural, =0 {} one { · # failed} other { · # failed}}",
});

const unknownFlagMessage = defineMessage<{ flag: string }>({
  id: "upload.review.flag.other",
  defaultMessage: "Pixel risk: {flag}.",
});
const titleMessage = defineMessage<{ label: string; modality: string; count: number }>({
  id: "upload.review.series",
  defaultMessage: "{label} · {modality} · {count, plural, one {# file} other {# files}}",
});
const summaryMessage = defineMessage<{ action: string; count: number; fields: string }>({
  id: "upload.review.summary",
  defaultMessage: "{action} ({count, plural, one {# field} other {# fields}}): {fields}",
});
const studyMessage = defineMessage<{ n: number; timepoint: string }>({
  id: "upload.review.study",
  defaultMessage: "Study {n}{timepoint, select, none {} other { · {timepoint}}}",
});
const fileMessage = defineMessage<{ file: string; count: number }>({
  id: "upload.review.file",
  defaultMessage: "{file}: {count, plural, =0 {nothing removed} one {# change} other {# changes}}",
});

const scanMessage = defineMessage<{
  count: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}>({
  id: "upload.review.scan",
  defaultMessage:
    "Scan region: columns {left}–{right}, rows {top}–{bottom} of {width} × {height}{count, plural, one {} other { (# regions)}}. Burned-in text is usually outside it.",
});
const bandMessage = defineMessage<{ rows: number }>({
  id: "upload.review.scanBand",
  defaultMessage: "Check the {rows, plural, one {row} other {# rows}} above the scan region.",
});

/** The bounds of an image's calibrated regions together, and the image's size. */
interface ScanLayout {
  readonly count: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

/** The distinct region layouts of a series' images, at most three. */
function scanLayouts(assets: readonly AssetReview[]): ScanLayout[] {
  const layouts = new Map<string, ScanLayout>();
  for (const { scan } of assets) {
    if (!scan || scan.regions.length === 0) continue;
    const layout: ScanLayout = {
      count: scan.regions.length,
      left: Math.min(...scan.regions.map(({ x0 }) => x0)),
      right: Math.max(...scan.regions.map(({ x1 }) => x1)),
      top: Math.min(...scan.regions.map(({ y0 }) => y0)),
      bottom: Math.max(...scan.regions.map(({ y1 }) => y1)),
      width: scan.columns,
      height: scan.rows,
    };
    layouts.set(JSON.stringify(layout), layout);
  }
  return [...layouts.values()].slice(0, 3);
}

/**
 * Where an ultrasound image's burned-in text likely is: outside the regions the scanner
 * calibrated, drawn as a sketch of the frame (the band outside shaded) with the bounds in words.
 */
function ScanHints({ assets }: { readonly assets: readonly AssetReview[] }) {
  const intl = useIntl();
  const layouts = scanLayouts(assets);
  if (layouts.length === 0) return null;
  return (
    <ul className="flex flex-col gap-2 text-sm" data-guide="upload-review-scan">
      {layouts.map((layout) => {
        const scale = 96 / Math.max(layout.width, layout.height);
        const [w, h] = [layout.width * scale, layout.height * scale];
        return (
          <li key={JSON.stringify(layout)} className="flex items-start gap-3">
            <svg
              aria-hidden
              width={w}
              height={h}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              className="shrink-0 rounded-sm border border-line bg-warn/30"
            >
              <rect
                x={layout.left}
                y={layout.top}
                width={layout.right - layout.left + 1}
                height={layout.bottom - layout.top + 1}
                className="fill-surface"
              />
            </svg>
            <span className="min-w-0 break-words">
              {intl.formatMessage(scanMessage, layout)}
              {layout.top > 0 && <> {intl.formatMessage(bandMessage, { rows: layout.top })}</>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function flagMessage(intl: IntlShape, flag: string): string {
  const message = flagMessages[flag];
  return message ? intl.formatMessage(message) : intl.formatMessage(unknownFlagMessage, { flag });
}

/** The fields changed in any asset of the series, by action, in the order first seen. */
function summarize(assets: readonly AssetReview[]): Map<AssetChange["action"], string[]> {
  const byAction = new Map<AssetChange["action"], Set<string>>();
  for (const asset of assets) {
    for (const { field, action } of asset.changes) {
      byAction.set(action, (byAction.get(action) ?? new Set()).add(field));
    }
  }
  return new Map([...byAction].map(([action, fields]) => [action, [...fields]]));
}

/** The distinct cleaned values of the series' C changes, as `field: value`, in the order seen. */
function cleanedValues(assets: readonly AssetReview[]): string[] {
  const seen = new Set<string>();
  for (const asset of assets) {
    for (const { field, action, value } of asset.changes) {
      if (action === "C" && value !== undefined) seen.add(`${field}: ${value}`);
    }
  }
  return [...seen];
}

/** Each file's changes, rendered only while the disclosure is open (series can be large). */
function FileChanges({ assets }: { readonly assets: readonly AssetReview[] }) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  return (
    <details
      className="text-sm"
      onToggle={(event) => setOpen(event.currentTarget.open)}
      data-guide="upload-review-files"
    >
      <summary className="min-h-6 cursor-pointer rounded-control py-0.5 text-fg-muted outline-none focus-visible:focus-ring">
        <FormattedMessage {...messages.files} />
      </summary>
      {open && (
        <ul className="mt-2 flex flex-col gap-1">
          {assets.map((asset) => (
            <li key={asset.files.join("\n")} className="break-words">
              <span className="font-mono text-xs">
                {intl.formatMessage(fileMessage, {
                  file: asset.files.join(" + "),
                  count: asset.changes.length,
                })}
              </span>
              {asset.changes.length > 0 && (
                <span className="block text-xs text-fg-muted">
                  {asset.changes
                    .map(
                      ({ field, action }) =>
                        `${intl.formatMessage(actionMessages[action])} ${field}`,
                    )
                    .join("; ")}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

/** What the pixel tools need from the page: previews and text finding. */
export interface PixelServices {
  readonly preview: (series: PlanSeries, index: number) => Promise<PixelPreview>;
  readonly findText: (preview: PixelPreview) => Promise<TextBox[]>;
}

interface SeriesCardProps {
  readonly series: PlanSeries;
  readonly duplicate: Duplicate | undefined;
  readonly review: SeriesReview | undefined;
  readonly entries: ReadonlyMap<string, ManifestModality>;
  readonly showProblems: boolean;
  readonly pixels: PixelServices | undefined;
  readonly onChange: (update: (series: PlanSeries) => PlanSeries) => void;
}

function SeriesCard({
  series,
  duplicate,
  review,
  entries,
  showProblems,
  pixels,
  onChange,
}: SeriesCardProps) {
  const intl = useIntl();
  const { scanned } = series;
  const flagged = scanned.riskFlags.length > 0;
  const needsConfirmation = flagged && !series.excluded && !series.confirmed;
  let body: ReactNode;
  if (series.excluded) body = null;
  else if (!review || review.state === "running") {
    body = (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.running} />
      </p>
    );
  } else if (review.state === "failed") {
    body = (
      <p role="alert" className="text-sm text-error-fg" data-guide="upload-review-error">
        <FormattedMessage {...messages.failed} /> {errorMessage(intl, review.error)}
      </p>
    );
  } else {
    const summary = summarize(review.assets);
    const cleaned = cleanedValues(review.assets);
    body = (
      <>
        {summary.size === 0 ? (
          <p className="text-sm text-fg-muted">
            <FormattedMessage {...messages.nothing} />
          </p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm" data-guide="upload-review-summary">
            {[...summary].map(([action, fields]) => (
              <li key={action} className="break-words">
                {intl.formatMessage(summaryMessage, {
                  action: intl.formatMessage(actionMessages[action]),
                  count: fields.length,
                  fields: fields.join(", "),
                })}
              </li>
            ))}
          </ul>
        )}
        {cleaned.length > 0 && (
          <div className="flex flex-col gap-1 text-sm" data-guide="upload-review-cleaned">
            <p>
              <FormattedMessage {...messages.cleaned} />
            </p>
            <ul className="flex flex-col gap-1">
              {cleaned.map((line) => (
                <li key={line} className="break-words font-mono text-xs">
                  {line}
                </li>
              ))}
            </ul>
          </div>
        )}
        <FileChanges assets={review.assets} />
      </>
    );
  }

  return (
    <li
      className="flex flex-col gap-2 rounded-control border border-line p-3"
      data-guide="upload-review-series"
      data-state={
        series.excluded
          ? "excluded"
          : needsConfirmation
            ? "unconfirmed"
            : (review?.state ?? "running")
      }
    >
      <p className="text-sm font-medium">
        {intl.formatMessage(titleMessage, {
          label: scanned.label,
          modality: assignmentName(entries, series.modality, series.sequence),
          count: scanned.assets.length,
        })}
      </p>
      {duplicate && (
        <p
          role="status"
          className={cn(
            "rounded-control p-2 text-sm",
            duplicate.samePatient && duplicate.exact
              ? "border border-line bg-subtle"
              : "border border-warn/40 bg-warn/10",
          )}
          data-guide="upload-review-duplicate"
        >
          {intl.formatMessage(
            duplicateMessages[
              !duplicate.exact ? "similar" : duplicate.samePatient ? "resume" : "copy"
            ],
            { pseudonym: duplicate.pseudonym },
          )}
        </p>
      )}
      {flagged && !series.excluded && (
        <div className="flex flex-col gap-2 rounded-control border border-warn/40 bg-warn/10 p-2">
          <ul className="flex flex-col gap-1 text-sm" data-guide="upload-review-flags">
            {scanned.riskFlags.map((flag) => (
              <li key={flag} className="flex flex-wrap items-center gap-2">
                <TriangleAlert aria-hidden className="size-4 shrink-0 text-warn-fg" />
                {flagMessage(intl, flag)}
              </li>
            ))}
          </ul>
          {review?.state === "done" && <ScanHints assets={review.assets} />}
          <Checkbox
            isSelected={series.confirmed}
            onChange={(confirmed) => onChange((current) => ({ ...current, confirmed }))}
            isInvalid={showProblems && needsConfirmation}
            data-guide="upload-review-confirm"
          >
            <FormattedMessage {...messages.confirm} />
          </Checkbox>
          {showProblems && needsConfirmation && (
            <p className="text-sm text-error-fg">
              <FormattedMessage {...messages.confirmNeeded} />
            </p>
          )}
        </div>
      )}
      {body}
      {pixels && scanned.pixels && !series.excluded && (
        <PixelTools
          images={scanned.assets.length}
          masks={series.masks ?? []}
          onMasks={(masks) => onChange((current) => ({ ...current, masks }))}
          preview={(index) => pixels.preview(series, index)}
          findText={pixels.findText}
        />
      )}
      <Checkbox
        isSelected={series.excluded}
        onChange={(excluded) => onChange((current) => ({ ...current, excluded }))}
        data-guide="upload-review-exclude"
      >
        <FormattedMessage {...messages.exclude} />
      </Checkbox>
    </li>
  );
}

export interface ReviewViewProps {
  readonly patients: readonly PlanPatient[];
  readonly reviews: ReadonlyMap<string, SeriesReview>;
  readonly entries: ReadonlyMap<string, ManifestModality>;
  readonly structure: Structure | undefined;
  readonly showProblems: boolean;
  /** Series the project may already hold, by plan key (`duplicates.ts`). */
  readonly duplicates?: ReadonlyMap<string, Duplicate>;
  /** The pixel tools' services; without them, no series shows the tools. */
  readonly pixels?: PixelServices;
  readonly onChange: (patient: string, update: (patient: PlanPatient) => PlanPatient) => void;
}

export function ReviewView({
  patients,
  reviews,
  entries,
  structure,
  showProblems,
  duplicates,
  pixels,
  onChange,
}: ReviewViewProps) {
  const intl = useIntl();
  const timepointName = (study: PlanStudy) => {
    const timepoint = structure?.timepoints?.find(({ id }) => id === study.timepoint);
    return timepoint ? nameOf(timepoint.name, timepoint.id) : (study.timepoint ?? "none");
  };
  const setSeries =
    (patient: string, study: string, key: string) => (update: (series: PlanSeries) => PlanSeries) =>
      onChange(patient, (current) => ({
        ...current,
        studies: current.studies.map((s) =>
          s.key !== study
            ? s
            : { ...s, series: s.series.map((item) => (item.key === key ? update(item) : item)) },
        ),
      }));

  const all = patients.flatMap((patient) => patient.studies.flatMap(included));
  const verdict = {
    files: all.reduce((sum, { scanned }) => sum + scanned.assets.length, 0),
    series: all.length,
    pixels: all.filter((series) => series.scanned.riskFlags.length > 0 && !series.confirmed).length,
    text: all.filter((series) => {
      const review = reviews.get(series.key);
      return review?.state === "done" && cleanedValues(review.assets).length > 0;
    }).length,
    failed: all.filter((series) => reviews.get(series.key)?.state === "failed").length,
  };
  return (
    <div className="flex flex-col gap-4" data-guide="upload-review">
      <p className="text-sm font-medium" data-guide="upload-review-verdict">
        {intl.formatMessage(verdictMessage, verdict)}
      </p>
      {patients
        .filter((patient) => patient.studies.length > 0)
        .map((patient) => (
          <section
            key={patient.key}
            className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-4"
            aria-label={patient.pseudonym}
            data-guide="upload-review-patient"
          >
            <h3 className="font-mono text-sm font-semibold">{patient.pseudonym}</h3>
            {patient.studies.map((study, i) => (
              <div key={study.key} className="flex flex-col gap-2">
                <h4 className="text-sm font-medium">
                  {intl.formatMessage(studyMessage, { n: i + 1, timepoint: timepointName(study) })}
                </h4>
                <ul className="flex flex-col gap-2">
                  {study.series.map((series) => (
                    <SeriesCard
                      key={series.key}
                      series={series}
                      duplicate={duplicates?.get(series.key)}
                      review={reviews.get(series.key)}
                      entries={entries}
                      showProblems={showProblems}
                      pixels={pixels}
                      onChange={setSeries(patient.key, study.key, series.key)}
                    />
                  ))}
                </ul>
                <MissingSeries structure={structure} study={study} entries={entries} />
              </div>
            ))}
          </section>
        ))}
    </div>
  );
}
