/**
 * Uploading to a project (spec §7): pick files or folders, assign each source patient a
 * pseudonym (with the site's local mapping file), fill in clinical forms, then de-identify,
 * encrypt and upload. Modality plugins parse and de-identify the files in their ingest workers
 * (`upload/ingest.ts`); real patient IDs and plaintext never leave this page.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { importUidKey, patientDateShift } from "@yggdrasil/deid";
import type { Manifest, ManifestModality } from "@yggdrasil/specs";
import { Button, buttonClasses, DropZone, ProgressBar, Select, SelectItem } from "@yggdrasil/ui";
import { isAbort } from "@yggdrasil/upload/retry";
import {
  ArrowLeft,
  Download,
  FilePlus2,
  FolderOpen,
  ListChecks,
  PanelsTopLeft,
  Upload,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { FileTrigger } from "react-aria-components";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type IntlShape,
  useIntl,
} from "react-intl";
import { ApiError } from "../api/client.ts";
import { useDocsLink } from "../api/instance.ts";
import { KEYED, type LockReason, onLock } from "../crypto/keys.ts";
import { seriesAssetsQuery } from "../data/assets.ts";
import type { ProjectIndex } from "../data/projectIndex.ts";
import { projectIndexQuery } from "../data/sync.ts";
import { errorMessage } from "../errors.ts";
import { useGuideRunning, usePageGuide } from "../guides/GuideContext.tsx";
import { uploadTour } from "../guides/generate.ts";
import { useTourOptions } from "../guides/hooks.ts";
import { registry } from "../plugins.ts";
import { pluginMessage } from "../pluginText.ts";
import { waitingText } from "../processors/stacking.tsx";
import { startUploadJobs, type TriggerReport } from "../processors/trigger.ts";
import { type Project, projectKeysQuery, projectQuery, sitesQuery } from "../projects/data.ts";
import { deidSecret, ensureDeidSecret } from "../projects/deidSecret.ts";
import { ProjectForgotten } from "../projects/ProjectForgotten.tsx";
import { ExamplePatient } from "../upload/ExamplePatient.tsx";
import { type HostScan, IngestHost, type UploadFile } from "../upload/ingest.ts";
import { forgetInterrupted, interruptedUpload, keepInterrupted } from "../upload/interrupted.ts";
import {
  downloadMapping,
  formulaLike,
  type Mapping,
  MappingError,
  parseMapping,
  savesThroughDialog,
} from "../upload/mapping.ts";
import { findText, stopOcr } from "../upload/ocr.ts";
import { PatientCard } from "../upload/PatientCard.tsx";
import { ProgressView, uploadError } from "../upload/ProgressView.tsx";
import {
  addedPatient,
  applyMapping,
  effectiveForm,
  fixPseudonyms,
  hasSeries,
  included,
  mergeMapping,
  type PlanPatient,
  planFromScan,
  planProblems,
  takenPseudonyms,
  takesDicom,
  unconfirmedSeries,
  withGeneratedPseudonyms,
  withTimepoints,
} from "../upload/plan.ts";
import { type PixelServices, ReviewView, type SeriesReview } from "../upload/ReviewView.tsx";
import {
  forgetKeptUpload,
  type KeptUpload,
  keptUploadSaver,
  loadKeptUpload,
} from "../upload/resume.ts";
import {
  type PatientState,
  patientIdOf,
  runUpload,
  type SeriesProgress,
  UploadRun,
} from "../upload/run.ts";
import { UploadProcessors } from "../upload/UploadProcessors.tsx";
import { manifestQuery } from "../wizard/setup.ts";
import { openedManifestQuery } from "../wizard/text.ts";

const route = getRouteApi("/app/keys/projects/$projectId/upload");

const messages = defineMessages({
  title: { id: "upload.title", defaultMessage: "Upload data" },
  back: { id: "upload.back", defaultMessage: "Project" },
  loading: { id: "upload.loading", defaultMessage: "Loading the project…" },
  notFound: {
    id: "upload.notFound",
    defaultMessage: "No such project, or you are not an active member of it.",
  },
  notAllowed: {
    id: "upload.notAllowed",
    defaultMessage:
      "You cannot upload to this project: it needs an active project and upload rights.",
  },
  intro: {
    id: "upload.intro",
    defaultMessage:
      "Files are de-identified and encrypted on this device. Real patient IDs never leave it.",
  },
  site: { id: "upload.site", defaultMessage: "Site" },
  pickSite: { id: "upload.pickSite", defaultMessage: "Choose the site this data comes from." },
  noSites: {
    id: "upload.noSites",
    defaultMessage:
      "The project has no site yet, and every upload names the site its data comes from. Ask a project admin to add one.",
  },
  noSitesAdmin: {
    id: "upload.noSitesAdmin",
    defaultMessage:
      "The project has no site yet, and every upload names the site its data comes from. Add one in the setup's Basics step; it applies at once, with no new manifest version.",
  },
  addSite: { id: "upload.addSite", defaultMessage: "Add a site in Basics" },
  files: { id: "upload.files", defaultMessage: "Files" },
  drop: { id: "upload.drop", defaultMessage: "Drop files or folders here." },
  dropLabel: { id: "upload.dropLabel", defaultMessage: "Files to upload" },
  chooseFiles: { id: "upload.chooseFiles", defaultMessage: "Choose files" },
  chooseFolder: { id: "upload.chooseFolder", defaultMessage: "Choose a folder" },
  clearFiles: { id: "upload.clearFiles", defaultMessage: "Clear files" },
  scanning: { id: "upload.scanning", defaultMessage: "Reading the files…" },
  kept: {
    id: "upload.kept",
    defaultMessage:
      "An upload to this project stopped before it was complete. Choose the same files again to continue it: only what is missing is uploaded.",
  },
  discard: { id: "upload.discard", defaultMessage: "Discard this upload" },
  formatsHelp: {
    id: "upload.formatsHelp",
    defaultMessage: "Which files can I upload?",
  },
  formatsLink: { id: "upload.formatsLink", defaultMessage: "Supported formats" },
  layoutTitle: { id: "upload.layout.title", defaultMessage: "How to arrange a folder" },
  layoutDicom: {
    id: "upload.layout.dicom",
    defaultMessage:
      "DICOM: any layout. Patients, studies and series come from the files' own tags; pick the folder as the scanner or PACS wrote it.",
  },
  layoutOther: {
    id: "upload.layout.other",
    defaultMessage:
      "Other formats (NIfTI, NRRD, photos, videos…): one folder per patient, named with the patient's ID, the files directly inside. Each file is one series; a word of its name picks the sequence (P001_t1ce.nii.gz is T1c).",
  },
  layoutVisits: {
    id: "upload.layout.visits",
    defaultMessage:
      "Several visits: one folder per visit, each holding the same patient folders (baseline/P001, follow-up/P001).",
  },
  layoutCheck: {
    id: "upload.layout.check",
    defaultMessage:
      "Nothing is sent before you press Upload: check each patient below and fix what the page guessed.",
  },
  layoutLink: { id: "upload.layout.link", defaultMessage: "Preparing data for upload" },
  newTab: { id: "upload.newTab", defaultMessage: "(opens in a new tab)" },
  renumbered: {
    id: "upload.renumbered",
    defaultMessage:
      "Another upload took some of the generated pseudonyms meanwhile. They have the next numbers now: check them, then upload again.",
  },
  noIngest: {
    id: "upload.noIngest",
    defaultMessage:
      "This version of the app cannot read files of this project's modalities. You can still add patients with their clinical forms.",
  },
  patients: { id: "upload.patients", defaultMessage: "Patients" },
  importMapping: { id: "upload.importMapping", defaultMessage: "Import mapping file" },
  downloadMapping: { id: "upload.downloadMapping", defaultMessage: "Download mapping file" },
  mappingFormulas: {
    id: "upload.mappingFormulas",
    defaultMessage:
      "Some IDs start with =, +, -, @ or a tab, which spreadsheets run as formulas. The mapping file puts an apostrophe before them so spreadsheets show them as text; importing the file removes it.",
  },
  mappingDownloadNote: {
    id: "upload.mappingDownloadNote",
    defaultMessage:
      "This browser saves the file as a download and may keep it in its download history.",
  },
  mappingHelp: {
    id: "upload.mappingHelp",
    defaultMessage:
      "The mapping file (CSV: real_id, pseudonym) stays with the site. Import it to reuse pseudonyms; it is never uploaded.",
  },
  addPatient: { id: "upload.addPatient", defaultMessage: "Add a patient without files" },
  noPatients: {
    id: "upload.noPatients",
    defaultMessage: "Add files, or a patient without files, to start.",
  },
  review: { id: "upload.review", defaultMessage: "Review" },
  reviewTitle: { id: "upload.reviewTitle", defaultMessage: "Review de-identification" },
  reviewIntro: {
    id: "upload.reviewIntro",
    defaultMessage:
      "This is what de-identification removes from each file before encryption. It cannot see the pixels: check every flagged series yourself.",
  },
  backToEdit: { id: "upload.backToEdit", defaultMessage: "Back" },
  upload: { id: "upload.upload", defaultMessage: "Upload" },
  fixProblems: {
    id: "upload.fixProblems",
    defaultMessage: "Fix the marked fields before uploading.",
  },
  reviewRunning: {
    id: "upload.reviewRunning",
    defaultMessage: "Wait until every series is reviewed.",
  },
  reviewProblems: {
    id: "upload.reviewProblems",
    defaultMessage:
      "Confirm or leave out every flagged series, and leave out series that cannot be de-identified.",
  },
  noSecret: {
    id: "upload.noSecret",
    defaultMessage:
      "The project has no de-identification key yet. A project admin creates it by uploading first.",
  },
  interrupted: {
    id: "upload.interrupted",
    defaultMessage:
      "Locking the keys stopped this upload and dropped its de-identified data. The files are read again from your device.",
  },
  cancel: { id: "upload.cancel", defaultMessage: "Cancel" },
  resume: { id: "upload.resume", defaultMessage: "Resume" },
  cancelled: {
    id: "upload.cancelled",
    defaultMessage: "Upload stopped. Resume to continue where it stopped.",
  },
  failedSome: {
    id: "upload.failedSome",
    defaultMessage: "Some items failed. Resume to try them again.",
  },
  done: { id: "upload.done", defaultMessage: "Upload complete." },
  workspace: { id: "upload.workspace", defaultMessage: "Open the workspace" },
  more: { id: "upload.more", defaultMessage: "Upload more" },
  leave: {
    id: "upload.leave",
    defaultMessage: "An upload is running. Leaving stops it.",
  },
});

const jobsStarted = defineMessage<{ name: string; count: number }>({
  id: "upload.jobs.started",
  defaultMessage: "{name}: {count, plural, one {# job} other {# jobs}} started on the new data.",
});
const jobsFailed = defineMessage<{ name: string; error: string }>({
  id: "upload.jobs.failed",
  defaultMessage: "{name}: jobs not started. {error}",
});
const jobsWaiting = defineMessage<{ name: string; inputs: string }>({
  id: "upload.jobs.waiting",
  defaultMessage: "{name}: waiting for {inputs}. It starts by itself once they are there.",
});
const jobsNotAllowed = defineMessage<{ name: string }>({
  id: "upload.jobs.notAllowed",
  defaultMessage:
    "{name} runs on new data, but your role does not run processors: ask an admin to run it.",
});
const jobsUnlisted = defineMessage<{ error: string }>({
  id: "upload.jobs.unlisted",
  defaultMessage: "Processors that run on upload were not started. {error}",
});

const scanProgressMessage = defineMessage<{ done: number; total: number }>({
  id: "upload.scanProgress",
  defaultMessage: "{done} of {total, plural, one {# file} other {# files}}",
});

const summaryMessage = defineMessage<{ files: number; series: number; patients: number }>({
  id: "upload.summary",
  defaultMessage:
    "{files, plural, one {# file} other {# files}}: {series, plural, one {# series} other {# series}} of {patients, plural, one {# patient} other {# patients}}.",
});
/** Why files are not uploaded, in the order the page lists them. */
type RejectReason =
  | "format"
  | "not-part10"
  | "modality"
  | "too-large"
  | "unreadable"
  | "duplicate"
  | "partner"
  | "bzip2"
  | "avi"
  | "slide"
  | "slideLabel"
  | "mesh"
  | "signal"
  | "wfdb";

/** The reason of each ingest reject code (`RejectCode`); other codes read as unreadable. */
const REASONS: Readonly<Record<string, RejectReason>> = {
  format: "format",
  "no-entry": "format",
  "not-part10": "not-part10",
  modality: "modality",
  "too-large": "too-large",
  unreadable: "unreadable",
  duplicate: "duplicate",
  "nrrd-data": "partner",
  "nifti-pair": "partner",
  "nrrd-bzip2": "bzip2",
  avi: "avi",
  "slide-format": "slide",
  "slide-label": "slideLabel",
  "mesh-format": "mesh",
  "signal-format": "signal",
  "wfdb-data": "wfdb",
};

const rejectMessages = {
  format: defineMessage<{ count: number; names: string }>({
    id: "upload.unrecognized",
    defaultMessage:
      "{count, plural, one {# file is} other {# files are}} not of a format this project accepts: {names}",
  }),
  "not-part10": defineMessage<{ count: number; names: string }>({
    id: "upload.rejectedPart10",
    defaultMessage:
      "{count, plural, one {# file is} other {# files are}} named as DICOM but not a DICOM Part 10 file, nor a data set that starts with a DICOM element: {names}",
  }),
  modality: defineMessage<{ count: number; names: string }>({
    id: "upload.rejectedModality",
    defaultMessage:
      "{count, plural, one {# DICOM file has} other {# DICOM files have}} a Modality that no modality of this project takes: {names}",
  }),
  "too-large": defineMessage<{ count: number; names: string }>({
    id: "upload.rejectedTooLarge",
    defaultMessage:
      "{count, plural, one {# file is} other {# files are}} larger than 2 GiB, the most this app de-identifies: {names}",
  }),
  unreadable: defineMessage<{ count: number; names: string }>({
    id: "upload.rejected",
    defaultMessage: "{count, plural, one {# file} other {# files}} could not be read: {names}",
  }),
  duplicate: defineMessage<{ count: number; names: string }>({
    id: "upload.rejectedDuplicate",
    defaultMessage:
      "{count, plural, one {# file repeats} other {# files repeat}} a DICOM instance found in another file: {names}",
  }),
  partner: defineMessage<{ count: number; names: string }>({
    id: "upload.rejectedPartner",
    defaultMessage:
      "{count, plural, one {# file lacks} other {# files lack}} its other half: an NRRD header and its data files, or a NIfTI .hdr and its .img, must be in the same folder: {names}",
  }),
  bzip2: defineMessage<{ count: number; names: string }>({
    id: "upload.rejectedBzip2",
    defaultMessage:
      "{count, plural, one {# NRRD file uses} other {# NRRD files use}} bzip2 compression, which this app cannot read. Save the volume with raw or gzip encoding: {names}",
  }),
  avi: defineMessage<{ count: number; names: string }>({
    id: "upload.rejectedAvi",
    defaultMessage:
      "{count, plural, one {# file is an AVI video} other {# files are AVI videos}}, which this app does not take. Convert to MP4 or WebM first (for example with FFmpeg), then upload: {names}",
  }),
  slide: defineMessage<{ count: number; names: string }>({
    id: "upload.rejectedSlide",
    defaultMessage:
      "{count, plural, one {# slide is} other {# slides are}} of a form this app does not read (NDPI, MIRAX, TIFF tiles in JPEG 2000, DICOM slides of several focal planes or optical paths, or in a transfer syntax other than JPEG, JPEG 2000, HTJ2K or uncompressed). Convert to a pyramidal TIFF or OME-TIFF with JPEG tiles first (for example with vips or bfconvert), then upload: {names}",
  }),
  slideLabel: defineMessage<{ count: number; names: string }>({
    id: "upload.rejectedSlideLabel",
    defaultMessage:
      "{count, plural, one {# DICOM file is} other {# DICOM files are}} a slide's label, overview or thumbnail picture, left out: the label and the overview show the glass slide's label. The slide's levels are uploaded: {names}",
  }),
  mesh: defineMessage<{ count: number; names: string }>({
    id: "upload.rejectedMesh",
    defaultMessage:
      "{count, plural, one {# mesh file is} other {# mesh files are}} not a surface mesh this app reads: a point cloud without faces, a damaged file, or a form of STL, PLY or OBJ it does not know. Export it again as a binary STL or PLY with faces, then upload: {names}",
  }),
  signal: defineMessage<{ count: number; names: string }>({
    id: "upload.rejectedSignal",
    defaultMessage:
      "{count, plural, one {# recording is} other {# recordings are}} in a form this app does not read: discontinuous EDF+ (EDF+D), multi-segment WFDB records, WFDB formats other than 16, 61, 80, 160, 212, 24 and 32, or compressed DICOM waveforms. Convert to continuous EDF or WFDB format 16 first, then upload: {names}",
  }),
  wfdb: defineMessage<{ count: number; names: string }>({
    id: "upload.rejectedWfdb",
    defaultMessage:
      "{count, plural, one {# WFDB file is} other {# WFDB files are}} missing its partner: a header (.hea) whose signal files are not in its folder, or a signal file (.dat) no header names. Choose the record's header and signal files together: {names}",
  }),
} satisfies Record<RejectReason, unknown>;

const pluginRejectMessage = defineMessage<{ count: number; reason: string; names: string }>({
  id: "upload.rejectedPlugin",
  defaultMessage:
    "{count, plural, one {# file is} other {# files are}} left out. {reason}: {names}",
});

const REASON_ORDER = Object.keys(rejectMessages) as RejectReason[];

/** Files left out for one reason: the app's, or one a plugin gave (plugin API 1.10.0). */
type Rejection =
  | { readonly reason: RejectReason; readonly files: File[] }
  | { readonly reason: "plugin"; readonly text: string; readonly files: File[] };

/**
 * The files the scan leaves out, grouped by reason: the app's in {@link REASON_ORDER}, then those
 * a plugin explained, by the reason's text. A plugin's code the app does not know, given no
 * reason, reads as unreadable.
 */
function rejections(intl: IntlShape, scan: HostScan): Rejection[] {
  const byReason = new Map<RejectReason, File[]>();
  const byText = new Map<string, File[]>();
  const add = (reason: RejectReason, file: File) =>
    byReason.set(reason, [...(byReason.get(reason) ?? []), file]);
  for (const file of scan.unrecognized) add("format", file);
  for (const { file, code, reason } of scan.rejected) {
    const known = REASONS[code];
    if (known || !reason) add(known ?? "unreadable", file);
    else {
      const text = pluginMessage(intl, reason);
      byText.set(text, [...(byText.get(text) ?? []), file]);
    }
  }
  return [
    ...REASON_ORDER.flatMap((reason) => {
      const files = byReason.get(reason);
      return files ? [{ reason, files }] : [];
    }),
    ...[...byText].map(([text, files]) => ({ reason: "plugin" as const, text, files })),
  ];
}
const mappingErrorMessage = defineMessage<{ line: number }>({
  id: "upload.mappingError",
  defaultMessage: "The mapping file is not valid (line {line}). Expected CSV: real_id, pseudonym.",
});
const mappingLoadedMessage = defineMessage<{ count: number }>({
  id: "upload.mappingLoaded",
  defaultMessage: "Mapping file read: {count, plural, one {# patient} other {# patients}}.",
});

type Phase = "edit" | "review" | "running" | "stopped" | "done";

/** How often a running upload's progress is kept in the draft store, at most. */
const KEEP_INTERVAL_MS = 1000;

/** A picked file with its path from the picked folder, or its bare name. */
const picked = (list: FileList | null): UploadFile[] =>
  [...(list ?? [])].map((file) => ({ file, path: file.webkitRelativePath || file.name }));

function names(files: readonly File[]): string {
  const shown = files.slice(0, 5).map((file) => file.webkitRelativePath || file.name);
  return files.length > 5 ? `${shown.join(", ")}, …` : shown.join(", ");
}

export function UploadPage() {
  const intl = useIntl();
  const { projectId } = route.useParams();
  const project = useQuery(projectQuery(projectId));
  if (project.error instanceof ApiError && project.error.status === 404) {
    return (
      <div className="mx-auto flex max-w-4xl flex-col gap-2">
        <p role="alert" className="mx-auto max-w-3xl text-sm">
          <FormattedMessage {...messages.notFound} />
        </p>
        <ProjectForgotten projectId={projectId} />
      </div>
    );
  }
  if (project.isError) {
    return (
      <p role="alert" className="mx-auto max-w-3xl text-sm text-error-fg">
        {errorMessage(intl, project.error)}
      </p>
    );
  }
  if (!project.data) {
    return (
      <p role="status" className="mx-auto max-w-3xl text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  }
  return <ProjectUpload project={project.data} />;
}

function ProjectUpload({ project }: { project: Project }) {
  const intl = useIntl();
  const version = project.manifestVersion ?? 0;
  const allowed =
    project.status === "active" &&
    version > 0 &&
    !!project.membership?.permissions.includes("data.upload");
  const published = useQuery({ ...manifestQuery(project.id, version), enabled: allowed });
  const opened = useQuery({
    ...openedManifestQuery(project.id, version, published.data?.manifest ?? ""),
    enabled: allowed && published.data !== undefined,
  });
  const sites = useQuery({ ...sitesQuery(project.id), enabled: allowed });
  const index = useQuery({ ...projectIndexQuery(project.id), enabled: allowed });
  // An upload a reload or a crash stopped, kept in the encrypted draft store.
  const kept = useQuery({
    queryKey: [...KEYED, project.id, "kept-upload"],
    queryFn: async () => (await loadKeptUpload(project.id)) ?? null,
    enabled: allowed,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const manifest = useMemo(
    () => (opened.data ? (JSON.parse(opened.data.text) as Manifest) : undefined),
    [opened.data],
  );
  // The upload guide names this project's modalities, formats, form fields and series.
  const tourOptions = useTourOptions();
  const tour = useMemo(
    () => (manifest ? uploadTour({ ...tourOptions, manifest }) : null),
    [manifest, tourOptions],
  );
  usePageGuide(tour, allowed ? "upload" : undefined);

  const header = (
    <>
      <Link
        to="/projects/$projectId"
        params={{ projectId: project.id }}
        className="inline-flex items-center gap-1 self-start rounded-control text-sm text-fg-muted outline-none hover:text-fg focus-visible:focus-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        <FormattedMessage {...messages.back} />
      </Link>
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
        </h1>
        <p className="text-sm text-fg-muted">{project.title}</p>
      </header>
    </>
  );

  const failure = published.error ?? opened.error ?? sites.error ?? index.error;
  let body: ReactNode;
  if (!allowed) {
    body = (
      <p role="alert" className="text-sm">
        <FormattedMessage {...messages.notAllowed} />
      </p>
    );
  } else if (failure) {
    body = (
      <p role="alert" className="text-sm text-error-fg">
        {errorMessage(intl, failure)}
      </p>
    );
  } else if (!manifest || !sites.data || !index.data || kept.isPending) {
    body = (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  } else if (sites.data.length === 0) {
    // Every upload names its site: without one there is nothing to pick.
    const canSetUp = !!project.membership?.permissions.includes("manifest.edit");
    body = (
      <div className="flex flex-col items-start gap-2" data-guide="upload-no-sites">
        <p role="status" className="text-sm">
          <FormattedMessage {...(canSetUp ? messages.noSitesAdmin : messages.noSites)} />
        </p>
        {canSetUp && (
          <Link
            to="/projects/$projectId/setup"
            params={{ projectId: project.id }}
            search={{ step: "basics" }}
            className="rounded-control text-sm underline outline-none focus-visible:focus-ring"
          >
            <FormattedMessage {...messages.addSite} />
          </Link>
        )}
      </div>
    );
  } else {
    body = (
      <Uploader
        project={project}
        manifest={manifest}
        sites={sites.data}
        index={index.data}
        kept={kept.data ?? undefined}
      />
    );
  }
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4" data-guide="upload">
      {header}
      {body}
    </div>
  );
}

interface UploaderProps {
  readonly project: Project;
  readonly manifest: Manifest;
  readonly sites: readonly { id: string; name: string }[];
  readonly index: ProjectIndex;
  /** An upload kept to resume after a reload or a crash (`upload/resume.ts`). */
  readonly kept?: KeptUpload;
}

/** What the on-upload trigger did once the upload was over. */
function UploadJobs({ report, manifest }: { report: TriggerReport; manifest: Manifest }) {
  const intl = useIntl();
  const lines = [
    ...[...report.started].map(([name, count]) => intl.formatMessage(jobsStarted, { name, count })),
    ...[...report.failed].map(([name, error]) =>
      intl.formatMessage(jobsFailed, { name, error: errorMessage(intl, error) }),
    ),
    ...report.notAllowed.map((name) => intl.formatMessage(jobsNotAllowed, { name })),
    ...[...(report.waiting ?? [])].map(([name, waits]) =>
      intl.formatMessage(jobsWaiting, { name, inputs: waitingText(intl, manifest, waits) }),
    ),
    ...(report.error === undefined
      ? []
      : [intl.formatMessage(jobsUnlisted, { error: errorMessage(intl, report.error) })]),
  ];
  if (lines.length === 0) return null;
  return (
    <ul className="basis-full text-sm" data-guide="upload-jobs">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

function Uploader({ project, manifest, sites, index, kept: keptUpload }: UploaderProps) {
  const intl = useIntl();
  // While the guide runs, an empty page shows an example patient for the tour to point at.
  const guiding = useGuideRunning();
  const queryClient = useQueryClient();
  const membership = project.membership;
  const fixedSite = membership?.siteId ?? undefined;
  const formatsUrl = useDocsLink("formats/");
  const layoutUrl = useDocsLink("upload/");
  // An upload a Lock interrupted in this tab resumes here (`upload/interrupted.ts`).
  const [restored] = useState(() => interruptedUpload(project.id));
  // Otherwise an upload a reload or a crash stopped continues once its files are picked again.
  const [kept] = useState(() => (restored ? undefined : keptUpload));
  const [siteId, setSiteId] = useState<string | undefined>(
    fixedSite ??
      restored?.siteId ??
      kept?.siteId ??
      (sites.length === 1 ? sites[0]?.id : undefined),
  );
  const entries = useMemo(
    () => new Map<string, ManifestModality>(manifest.modalities.map((entry) => [entry.id, entry])),
    [manifest],
  );
  const form = manifest.structure?.clinicalForm ?? [];
  const structure = manifest.structure;
  const timepoints = useMemo(
    () => (manifest.structure?.timepoints ?? []).map(({ id }) => id),
    [manifest],
  );
  const host = useMemo(() => new IngestHost(registry, manifest.modalities), [manifest]);
  useEffect(
    () => () => {
      host.dispose();
      stopOcr();
    },
    [host],
  );
  // The review's pixel tools: pictures from the ingest workers, text from the OCR worker.
  const pixelServices = useMemo<PixelServices>(
    () => ({
      preview: (series, index) => host.preview(series, index),
      findText: ({ width, height, rgba }) => findText(width, height, rgba),
    }),
    [host],
  );

  const [files, setFiles] = useState<UploadFile[]>(() => [...(restored?.files ?? [])]);
  const [scan, setScan] = useState<HostScan | undefined>();
  const [scanning, setScanning] = useState(!!restored?.files.length);
  const [scanProgress, setScanProgress] = useState<{ done: number; total: number }>();
  const [notice, setNotice] = useState<{ text: string; alert: boolean } | undefined>(() =>
    restored
      ? { text: intl.formatMessage(messages.interrupted), alert: false }
      : kept
        ? { text: intl.formatMessage(messages.kept), alert: false }
        : undefined,
  );
  const [planned, setPlanPatients] = useState<PlanPatient[]>(() => [
    ...(restored?.patients ?? kept?.patients ?? []),
  ]);
  // Every change of the plan keeps the studies' default timepoints up to date: they continue
  // after an existing patient's studies once its pseudonym is known.
  const setPatients = (update: (previous: PlanPatient[]) => PlanPatient[]) =>
    setPlanPatients((previous) => withTimepoints(update(previous), index, timepoints));
  const [mapping, setMapping] = useState<Mapping>(
    () => restored?.mapping ?? kept?.mapping ?? new Map(),
  );
  // Patients found in files without a pseudonym show one from the project's pattern, pre-filled
  // and editable; it follows the site, the index and the plan until the upload starts.
  const siteName = sites.find((site) => site.id === siteId)?.name;
  const pattern = manifest.settings?.pseudonymPattern;
  const patients = useMemo(
    () => withGeneratedPseudonyms(planned, index, mapping, pattern, siteName),
    [planned, index, mapping, pattern, siteName],
  );
  const [showProblems, setShowProblems] = useState(false);
  const [phase, setPhase] = useState<Phase>(restored?.run || kept ? "stopped" : "edit");
  const [series, setSeries] = useState<ReadonlyMap<string, SeriesProgress>>(new Map());
  const [patientStates, setPatientStates] = useState<
    ReadonlyMap<string, { state: PatientState; error?: unknown }>
  >(new Map());
  const [failed, setFailed] = useState(0);
  const [jobs, setJobs] = useState<TriggerReport | undefined>();
  const [reviews, setReviews] = useState<ReadonlyMap<string, SeriesReview>>(new Map());
  const secret = useRef<Uint8Array | undefined>(undefined);
  const run = useRef(restored?.run ?? kept?.run ?? new UploadRun());
  const controller = useRef<AbortController | undefined>(undefined);

  // The upload is kept in the draft store from its start until it completes or is discarded.
  const latest = useRef({ siteId, patients, mapping });
  latest.current = { siteId, patients, mapping };
  const newSaver = () =>
    keptUploadSaver(project.id, () => ({ ...latest.current, run: run.current }));
  const saver = useRef<ReturnType<typeof keptUploadSaver> | undefined>(undefined);
  saver.current ??= newSaver();
  /** Saves the kept upload; a failure (keys locked meanwhile) only loses the chance to resume. */
  const keep = () => saver.current?.save().catch(() => {}) ?? Promise.resolve();
  // Completions are saved at most once a second, so the crypto worker keeps sealing meanwhile.
  const keepTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keepSoon = () => {
    keepTimer.current ??= setTimeout(() => {
      keepTimer.current = undefined;
      void keep();
    }, KEEP_INTERVAL_MS);
  };
  async function forgetKept() {
    clearTimeout(keepTimer.current);
    keepTimer.current = undefined;
    await saver.current?.stop();
    saver.current = newSaver();
    await forgetKeptUpload(project.id).catch(() => {});
  }

  // Locking stops the upload: its ingest workers are terminated and every de-identified byte is
  // dropped with them. The user's files, plan and the run's IDs are kept to resume after
  // unlocking (a sign-out keeps nothing).
  const onLocked = useRef<(reason: LockReason) => void>(() => {});
  useEffect(() => {
    onLocked.current = (reason) => {
      controller.current?.abort();
      host.dispose();
      stopOcr();
      run.current.dropPlaintext();
      secret.current = undefined;
      if (reason !== "manual" || phase === "done") return;
      if (files.length === 0 && patients.length === 0) return;
      const started = phase === "running" || phase === "stopped";
      keepInterrupted(project.id, {
        files,
        siteId,
        patients,
        mapping,
        run: started ? run.current : undefined,
      });
    };
  });
  useEffect(() => onLock((reason) => onLocked.current(reason)), []);

  // After unlocking: the interrupted upload's files are read again by new ingest workers.
  useEffect(() => {
    if (!restored) return;
    forgetInterrupted(project.id);
    if (restored.files.length === 0) return;
    let live = true;
    setScanning(true);
    host
      .scan(restored.files, (done, total) => {
        if (live) setScanProgress({ done, total });
      })
      .then(
        (result) => {
          if (!live) return;
          run.current.forgetIdentities();
          setScan(result);
          setPatients((previous) => planFromScan(result.series, previous, timepoints));
        },
        (error: unknown) => {
          if (live) setNotice({ text: errorMessage(intl, error), alert: true });
        },
      )
      .finally(() => {
        if (live) setScanning(false);
      });
    return () => {
      live = false;
    };
  }, [restored, project.id, host, timepoints, intl]);

  // Leaving the page stops a running upload: warn first.
  useEffect(() => {
    if (phase !== "running") return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [phase]);
  useEffect(() => () => controller.current?.abort(), []);

  async function addFiles(added: readonly UploadFile[]) {
    if (added.length === 0) return;
    const all = [...files, ...added];
    setFiles(all);
    setScanning(true);
    setScanProgress(undefined);
    setNotice(undefined);
    try {
      const result = await host.scan(all, (done, total) => setScanProgress({ done, total }));
      run.current.forgetIdentities();
      setScan(result);
      setPatients((previous) =>
        applyMapping(planFromScan(result.series, previous, timepoints), mapping),
      );
    } catch (error) {
      setNotice({ text: errorMessage(intl, error), alert: true });
    } finally {
      setScanning(false);
    }
  }

  function clearFiles() {
    host.dispose();
    setFiles([]);
    setScan(undefined);
    setPatients((previous) => planFromScan([], previous, timepoints));
  }

  async function importMapping(list: FileList | null) {
    const file = list?.[0];
    if (!file) return;
    try {
      const read = parseMapping(await file.text());
      setMapping(read);
      setPatients((previous) => applyMapping(previous, read));
      setNotice({
        text: intl.formatMessage(mappingLoadedMessage, { count: read.size }),
        alert: false,
      });
    } catch (error) {
      if (!(error instanceof MappingError)) throw error;
      setNotice({
        text: intl.formatMessage(mappingErrorMessage, { line: error.line }),
        alert: true,
      });
    }
  }

  const dicom = useMemo(() => takesDicom(manifest.modalities, registry), [manifest]);
  const problems = planProblems(patients, index, siteId, form, registry, dicom);
  // A pseudonym DICOM cannot hold is shown as it is typed; the rest after a first attempt.
  const problemsOf = (key: string) =>
    problems
      .filter((p) => p.patient === key && (showProblems || p.code === "pseudonym-dicom"))
      .map((p) => p.code);

  /** The project's `deid-uid` secret; an admin's first upload creates it. */
  async function loadSecret(): Promise<Uint8Array | undefined> {
    const canCreate = !!membership?.permissions.includes("manifest.edit");
    try {
      const loaded = canCreate
        ? await ensureDeidSecret(queryClient, project.id)
        : await deidSecret(queryClient, project.id);
      if (!loaded) setNotice({ text: intl.formatMessage(messages.noSecret), alert: true });
      return loaded ?? undefined;
    } catch (error) {
      setNotice({ text: errorMessage(intl, error), alert: true });
      return undefined;
    }
  }

  /** De-identifies every series in its ingest workers to show what is removed (spec §7). */
  async function review() {
    setShowProblems(true);
    if (!siteId || problems.length > 0) return;
    setNotice(undefined);
    const loaded = await loadSecret();
    if (!loaded) return;
    secret.current = loaded;
    setShowProblems(false);
    setPhase("review");
    const uidKey = await importUidKey(loaded);
    const all = patients.flatMap((patient) =>
      patient.studies.flatMap((study) => study.series.map((series) => ({ patient, series }))),
    );
    setReviews(new Map(all.map(({ series }) => [series.key, { state: "running" }])));
    const set = (key: string, value: SeriesReview) =>
      setReviews((previous) => new Map(previous).set(key, value));
    await Promise.all(
      all.map(async ({ patient, series }) => {
        try {
          const entry = entries.get(series.modality);
          if (!entry) throw new Error(`no modality entry ${series.modality}`);
          const id = patientIdOf(patient, run.current, index);
          const assets = await host.review(series, {
            entry,
            uidKey: loaded,
            dateShiftDays: await patientDateShift(uidKey, id),
            pseudonym: patient.pseudonym.trim(),
          });
          set(series.key, { state: "done", assets });
        } catch (error) {
          set(series.key, { state: "failed", error });
        }
      }),
    );
  }

  const toUpload = patients.flatMap((patient) => patient.studies.flatMap(included));
  const reviewProblems =
    unconfirmedSeries(patients).length > 0 ||
    toUpload.some(({ key }) => reviews.get(key)?.state === "failed");
  const reviewRunning = toUpload.some(({ key }) => reviews.get(key)?.state !== "done");

  async function start() {
    setShowProblems(true);
    if (!siteId || problems.length > 0) return;
    if (phase === "review" && (reviewProblems || reviewRunning)) return;
    setNotice(undefined);
    const loaded = secret.current ?? (await loadSecret());
    if (!loaded) return;
    secret.current = loaded;
    // Generated pseudonyms must still be free: another upload may have taken them meanwhile.
    // The fresh index gives them the next numbers, which the uploader checks before uploading.
    try {
      const fresh = await queryClient.fetchQuery({
        ...projectIndexQuery(project.id),
        staleTime: 0,
      });
      if (takenPseudonyms(patients, fresh)) {
        setNotice({ text: intl.formatMessage(messages.renumbered), alert: true });
        setPhase("edit");
        return;
      }
    } catch (error) {
      setNotice({ text: errorMessage(intl, error), alert: true });
      return;
    }
    // From here on they are the patients' pseudonyms, kept with the upload.
    const fixed = fixPseudonyms(patients);
    setPlanPatients(fixed);
    latest.current = { ...latest.current, patients: fixed };
    const abort = new AbortController();
    controller.current = abort;
    setPhase("running");
    setFailed(0);
    const plan = fixed.map((patient) => ({ ...patient, form: effectiveForm(patient, index) }));
    try {
      const result = await runUpload(
        plan,
        run.current,
        {
          projectId: project.id,
          siteId,
          entries,
          structure,
          index,
          host,
          uidSecret: loaded,
          refreshKeys: async () => {
            await queryClient.fetchQuery({ ...projectKeysQuery(project.id), staleTime: 0 });
          },
          onUploaded: async (uploaded) => {
            setJobs(await startUploadJobs(queryClient, project, manifest, uploaded));
          },
          save: keep,
          changed: keepSoon,
          storedAssets: async (seriesId) => {
            const { assets } = await queryClient.fetchQuery({
              ...seriesAssetsQuery(project.id, seriesId),
              staleTime: 0,
            });
            return assets.map(({ row, meta }) => ({ id: row.id, meta }));
          },
        },
        {
          onSeries: (key, progress) =>
            setSeries((previous) => new Map(previous).set(key, progress)),
          onPatient: (key, state, error) =>
            setPatientStates((previous) => new Map(previous).set(key, { state, error })),
        },
        abort.signal,
      );
      setFailed(result.failed);
      setPhase(result.failed > 0 ? "stopped" : "done");
      if (result.failed === 0) await forgetKept();
      else await keep();
    } catch (error) {
      setPhase("stopped");
      if (!isAbort(error) && !abort.signal.aborted) {
        setNotice({ text: uploadError(intl, error), alert: true });
      }
      await keep();
    } finally {
      controller.current = undefined;
      await queryClient.invalidateQueries({ queryKey: projectIndexQuery(project.id).queryKey });
    }
  }

  /** Forgets a kept upload the user does not want to continue, and starts afresh. */
  async function discard() {
    await forgetKept();
    setNotice(undefined);
    reset();
  }

  function reset() {
    host.dispose();
    stopOcr();
    run.current = new UploadRun();
    secret.current = undefined;
    setReviews(new Map());
    setFiles([]);
    setScan(undefined);
    setPlanPatients([]);
    setSeries(new Map());
    setPatientStates(new Map());
    setShowProblems(false);
    setJobs(undefined);
    setPhase("edit");
  }

  const fileCount = files.length;
  const rejected = scan ? rejections(intl, scan) : [];
  const seriesCount = scan?.series.length ?? 0;
  const editing = phase === "edit";
  const reviewing = phase === "review";
  // A kept upload's files are picked again before it resumes.
  const needsFiles = phase === "stopped" && files.length === 0 && patients.some(hasSeries);

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm">
        <FormattedMessage {...messages.intro} />
      </p>

      <section className="flex flex-col gap-2" aria-labelledby="upload-site">
        <h2 id="upload-site" className="text-lg font-semibold">
          <FormattedMessage {...messages.site} />
        </h2>
        {fixedSite ? (
          <p className="text-sm" data-guide="upload-site">
            {sites.find((site) => site.id === fixedSite)?.name ?? fixedSite}
          </p>
        ) : (
          <Select
            label={intl.formatMessage(messages.site)}
            placeholder={intl.formatMessage(messages.pickSite)}
            selectedKey={siteId ?? null}
            onSelectionChange={(key) => setSiteId(typeof key === "string" ? key : undefined)}
            isDisabled={!editing}
            isRequired
            isInvalid={showProblems && !siteId}
            errorMessage={intl.formatMessage(messages.pickSite)}
            data-guide="upload-site"
          >
            {sites.map((site) => (
              <SelectItem key={site.id} id={site.id}>
                {site.name}
              </SelectItem>
            ))}
          </Select>
        )}
      </section>

      {editing && <UploadProcessors project={project} manifest={manifest} />}

      {(editing || needsFiles) && (
        <section className="flex flex-col gap-2" aria-labelledby="upload-files">
          <h2 id="upload-files" className="text-lg font-semibold">
            <FormattedMessage {...messages.files} />
          </h2>
          {host.acceptsFiles ? (
            <DropZone
              aria-label={intl.formatMessage(messages.dropLabel)}
              onFiles={(dropped) => void addFiles(dropped)}
              data-guide="upload-drop"
            >
              <p>
                <FormattedMessage {...messages.drop} />
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                <FileTrigger allowsMultiple onSelect={(list) => void addFiles(picked(list))}>
                  <Button data-guide="upload-choose-files">
                    <FilePlus2 aria-hidden />
                    <FormattedMessage {...messages.chooseFiles} />
                  </Button>
                </FileTrigger>
                <FileTrigger acceptDirectory onSelect={(list) => void addFiles(picked(list))}>
                  <Button data-guide="upload-choose-folder">
                    <FolderOpen aria-hidden />
                    <FormattedMessage {...messages.chooseFolder} />
                  </Button>
                </FileTrigger>
              </div>
            </DropZone>
          ) : (
            <p className="text-sm text-fg-muted" data-guide="upload-no-ingest">
              <FormattedMessage {...messages.noIngest} />
            </p>
          )}
          {host.acceptsFiles && (
            <details className="text-sm" data-guide="upload-layout">
              <summary className="w-fit cursor-pointer rounded-control font-medium outline-none focus-visible:focus-ring">
                <FormattedMessage {...messages.layoutTitle} />
              </summary>
              <ul className="mt-2 flex list-disc flex-col gap-1 ps-5 text-fg-muted">
                <li>
                  <FormattedMessage {...messages.layoutDicom} />
                </li>
                <li>
                  <FormattedMessage {...messages.layoutOther} />
                </li>
                {(structure?.timepoints?.length ?? 0) > 1 && (
                  <li>
                    <FormattedMessage {...messages.layoutVisits} />
                  </li>
                )}
                <li>
                  <FormattedMessage {...messages.layoutCheck} />
                </li>
              </ul>
              {layoutUrl && (
                <a
                  href={layoutUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-block rounded-control text-fg underline underline-offset-2 outline-none focus-visible:focus-ring"
                >
                  <FormattedMessage {...messages.layoutLink} />
                  <span className="sr-only"> {intl.formatMessage(messages.newTab)}</span>
                </a>
              )}
            </details>
          )}
          {host.acceptsFiles && formatsUrl && (
            <p className="text-sm text-fg-muted" data-guide="upload-formats">
              <FormattedMessage {...messages.formatsHelp} />{" "}
              <a
                href={formatsUrl}
                target="_blank"
                rel="noreferrer"
                className="rounded-control text-fg underline underline-offset-2 outline-none focus-visible:focus-ring"
              >
                <FormattedMessage {...messages.formatsLink} />
                <span className="sr-only"> {intl.formatMessage(messages.newTab)}</span>
              </a>
            </p>
          )}
          {scanning && (
            <ProgressBar
              label={intl.formatMessage(messages.scanning)}
              isIndeterminate={!scanProgress}
              value={scanProgress?.done ?? 0}
              maxValue={Math.max(1, scanProgress?.total ?? 1)}
              valueLabel={scanProgress && intl.formatMessage(scanProgressMessage, scanProgress)}
              showValue
              data-guide="upload-scan-progress"
            />
          )}
          {scan && !scanning && (
            <div className="flex flex-col gap-1 text-sm" data-guide="upload-scan">
              <p role="status">
                {intl.formatMessage(summaryMessage, {
                  files: fileCount,
                  series: seriesCount,
                  patients: patients.filter(hasSeries).length,
                })}
              </p>
              {rejected.length > 0 && (
                <ul className="flex flex-col gap-1 text-warn-fg" data-guide="upload-rejected">
                  {rejected.map((rejection) => (
                    <li
                      key={
                        rejection.reason === "plugin"
                          ? `plugin:${rejection.text}`
                          : rejection.reason
                      }
                      data-guide="upload-rejected-reason"
                      data-reason={rejection.reason}
                    >
                      {rejection.reason === "plugin"
                        ? intl.formatMessage(pluginRejectMessage, {
                            count: rejection.files.length,
                            reason: rejection.text,
                            names: names(rejection.files),
                          })
                        : intl.formatMessage(rejectMessages[rejection.reason], {
                            count: rejection.files.length,
                            names: names(rejection.files),
                          })}
                    </li>
                  ))}
                </ul>
              )}
              <Button variant="ghost" className="self-start" onPress={clearFiles}>
                <FormattedMessage {...messages.clearFiles} />
              </Button>
            </div>
          )}
        </section>
      )}

      <section className="flex flex-col gap-3" aria-labelledby="upload-patients">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="upload-patients" className="me-auto text-lg font-semibold">
            <FormattedMessage {...messages.patients} />
          </h2>
          {editing && (
            <FileTrigger acceptedFileTypes={["text/csv", ".csv"]} onSelect={importMapping}>
              <Button data-guide="upload-import-mapping">
                <FormattedMessage {...messages.importMapping} />
              </Button>
            </FileTrigger>
          )}
          <Button
            onPress={() =>
              void downloadMapping(mergeMapping(mapping, patients), `${project.slug}-mapping.csv`)
            }
            isDisabled={mergeMapping(mapping, patients).size === 0}
            data-guide="upload-download-mapping"
          >
            <Download aria-hidden />
            <FormattedMessage {...messages.downloadMapping} />
          </Button>
        </div>
        <p className="text-xs text-fg-muted">
          <FormattedMessage {...messages.mappingHelp} />
          {!savesThroughDialog() && (
            <>
              {" "}
              <FormattedMessage {...messages.mappingDownloadNote} />
            </>
          )}
        </p>
        {[...mergeMapping(mapping, patients)].some((row) => row.some(formulaLike)) && (
          <p className="rounded-control border border-warn/40 bg-warn/10 p-2 text-sm">
            <FormattedMessage {...messages.mappingFormulas} />
          </p>
        )}
        {notice && (
          <p
            role={notice.alert ? "alert" : "status"}
            className={notice.alert ? "text-sm text-error-fg" : "text-sm"}
            data-guide="upload-notice"
          >
            {notice.text}
          </p>
        )}
        {editing ? (
          <>
            {patients.length === 0 &&
              (guiding ? (
                <ExamplePatient index={index} entries={entries} structure={structure} form={form} />
              ) : (
                <p className="text-sm text-fg-muted">
                  <FormattedMessage {...messages.noPatients} />
                </p>
              ))}
            {patients.map((patient) => (
              <PatientCard
                key={patient.key}
                patient={patient}
                index={index}
                entries={entries}
                structure={structure}
                form={form}
                problems={problemsOf(patient.key)}
                onChange={(update) =>
                  setPatients((previous) =>
                    previous.map((p) => (p.key === patient.key ? update(p) : p)),
                  )
                }
                onRemove={() =>
                  setPatients((previous) => previous.filter((p) => p.key !== patient.key))
                }
              />
            ))}
            <Button
              className="self-start"
              onPress={() => setPatients((previous) => [...previous, addedPatient(previous)])}
              data-guide="upload-add-patient"
            >
              <FormattedMessage {...messages.addPatient} />
            </Button>
          </>
        ) : reviewing ? (
          <>
            <h3 className="text-base font-semibold">
              <FormattedMessage {...messages.reviewTitle} />
            </h3>
            <p className="text-sm">
              <FormattedMessage {...messages.reviewIntro} />
            </p>
            <ReviewView
              patients={patients}
              reviews={reviews}
              entries={entries}
              structure={structure}
              showProblems={showProblems}
              pixels={pixelServices}
              onChange={(key, update) =>
                setPatients((previous) => previous.map((p) => (p.key === key ? update(p) : p)))
              }
            />
          </>
        ) : (
          <ProgressView patients={patients} series={series} patientStates={patientStates} />
        )}
      </section>

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        {editing && (
          <Button
            variant="primary"
            onPress={() => void review()}
            isDisabled={scanning || patients.length === 0}
            data-guide="upload-review"
          >
            <ListChecks aria-hidden />
            <FormattedMessage {...messages.review} />
          </Button>
        )}
        {reviewing && (
          <>
            <Button onPress={() => setPhase("edit")} data-guide="upload-back">
              <FormattedMessage {...messages.backToEdit} />
            </Button>
            <Button variant="primary" onPress={() => void start()} data-guide="upload-start">
              <Upload aria-hidden />
              <FormattedMessage {...messages.upload} />
            </Button>
          </>
        )}
        {phase === "running" && (
          <Button onPress={() => controller.current?.abort()} data-guide="upload-cancel">
            <FormattedMessage {...messages.cancel} />
          </Button>
        )}
        {phase === "stopped" && (
          <>
            <Button
              variant="primary"
              onPress={() => void start()}
              isDisabled={scanning || needsFiles}
              data-guide="upload-resume"
            >
              <FormattedMessage {...messages.resume} />
            </Button>
            {kept && (
              <Button onPress={() => void discard()} data-guide="upload-discard">
                <FormattedMessage {...messages.discard} />
              </Button>
            )}
          </>
        )}
        {phase === "done" && (
          <>
            <Link
              to="/projects/$projectId/workspace"
              params={{ projectId: project.id }}
              className={`${buttonClasses("primary")} hover:bg-ash-700 focus-visible:focus-ring`}
              data-guide="upload-workspace"
            >
              <PanelsTopLeft aria-hidden />
              <FormattedMessage {...messages.workspace} />
            </Link>
            <Button onPress={reset} data-guide="upload-more">
              <FormattedMessage {...messages.more} />
            </Button>
          </>
        )}
        <p role="status" className="text-sm" data-guide="upload-status" data-phase={phase}>
          {editing && showProblems && problems.length > 0 && (
            <FormattedMessage {...messages.fixProblems} />
          )}
          {reviewing && showProblems && reviewRunning && !reviewProblems && (
            <FormattedMessage {...messages.reviewRunning} />
          )}
          {reviewing && showProblems && reviewProblems && (
            <FormattedMessage {...messages.reviewProblems} />
          )}
          {phase === "running" && <FormattedMessage {...messages.leave} />}
          {phase === "stopped" &&
            (failed > 0 ? (
              <FormattedMessage {...messages.failedSome} />
            ) : (
              <FormattedMessage {...messages.cancelled} />
            ))}
          {phase === "done" && <FormattedMessage {...messages.done} />}
        </p>
        {jobs && <UploadJobs report={jobs} manifest={manifest} />}
      </div>
    </div>
  );
}
