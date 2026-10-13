/**
 * The review screen (spec §7 steps 4–5): per series, what de-identification removes from each
 * file and the pixel risk flags. A flagged series is uploaded only once the uploader confirms
 * they checked its pixels; any series can be left out.
 */
import type { AssetChange, AssetReview, PixelPreview } from "@yggdrasil/plugin-api";
import type { ManifestModality, Structure } from "@yggdrasil/specs";
import { Badge, Checkbox } from "@yggdrasil/ui";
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
import { PixelTools } from "./PixelTools.tsx";
import type { TextBox } from "./pixels.ts";
import type { PlanPatient, PlanSeries, PlanStudy } from "./plan.ts";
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
    defaultMessage: "I checked the pixels: they show nothing that identifies the patient.",
  },
  confirmNeeded: {
    id: "upload.review.confirmNeeded",
    defaultMessage: "Confirm, or leave this series out.",
  },
  exclude: { id: "upload.review.exclude", defaultMessage: "Leave this series out" },
  files: { id: "upload.review.files", defaultMessage: "Changes per file" },
  failed: { id: "upload.review.failed", defaultMessage: "This series cannot be de-identified:" },
  cleaned: {
    id: "upload.review.cleaned",
    defaultMessage: "Cleaned text that stays. Check it names no one:",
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
    defaultMessage: "The files say text is burned into the pixels.",
  },
  "recognizable-visual-features": {
    id: "upload.review.flag.recognizable",
    defaultMessage: "The files say the images may show recognizable features, such as a face.",
  },
  ultrasound: {
    id: "upload.review.flag.ultrasound",
    defaultMessage:
      "Ultrasound images and cine loops often show burned-in text: the patient's name, the date and the scanner's settings, usually above or beside the scan region.",
  },
  "secondary-capture": {
    id: "upload.review.flag.secondaryCapture",
    defaultMessage: "Secondary captures and screenshots often show burned-in text.",
  },
  photo: {
    id: "upload.review.flag.photo",
    defaultMessage: "Photos can show faces, name tags or other identifying details.",
  },
  video: {
    id: "upload.review.flag.video",
    defaultMessage:
      "Videos can show faces, and endoscopy towers often burn names and dates into the frames. Sound is removed.",
  },
  slide: {
    id: "upload.review.flag.slide",
    defaultMessage:
      "The slide's label, macro and overview pictures are removed, but handwriting or a label inside the scanned area stays in the tiles.",
  },
  surface: {
    id: "upload.review.flag.surface",
    defaultMessage:
      "Surface scans can show a face or other recognizable features, and colour scans the skin and its marks. The mesh's names, comments and header are removed; its shape is kept.",
  },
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
    "{count, plural, one {The scan region covers} other {The # scan regions cover}} columns {left}–{right} and rows {top}–{bottom} of {width} × {height} pixels. Burned-in names, dates and settings usually lie outside it.",
});
const bandMessage = defineMessage<{ rows: number }>({
  id: "upload.review.scanBand",
  defaultMessage:
    "Check the {rows, plural, one {pixel row} other {# pixel rows}} above the scan region first.",
});

/** The bounds of an image's calibrated regions together, and the image's size (WP-89). */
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
 * Where an ultrasound image's burned-in text likely is (WP-89): outside the regions the scanner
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
      <summary className="cursor-pointer rounded-control text-fg-muted outline-none focus-visible:focus-ring">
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

/** What the pixel tools need from the page (WP-93): previews and text finding. */
export interface PixelServices {
  readonly preview: (series: PlanSeries, index: number) => Promise<PixelPreview>;
  readonly findText: (preview: PixelPreview) => Promise<TextBox[]>;
}

interface SeriesCardProps {
  readonly series: PlanSeries;
  readonly review: SeriesReview | undefined;
  readonly entries: ReadonlyMap<string, ManifestModality>;
  readonly showProblems: boolean;
  readonly pixels: PixelServices | undefined;
  readonly onChange: (update: (series: PlanSeries) => PlanSeries) => void;
}

function SeriesCard({ series, review, entries, showProblems, pixels, onChange }: SeriesCardProps) {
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
      {flagged && !series.excluded && (
        <div className="flex flex-col gap-2 rounded-control border border-warn/40 bg-warn/10 p-2">
          <ul className="flex flex-col gap-1 text-sm" data-guide="upload-review-flags">
            {scanned.riskFlags.map((flag) => (
              <li key={flag} className="flex flex-wrap items-center gap-2">
                <Badge tone="warn">{flag}</Badge>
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

  return (
    <div className="flex flex-col gap-4" data-guide="upload-review">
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
