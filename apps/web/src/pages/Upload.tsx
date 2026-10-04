/**
 * Uploading to a project (spec §7): pick files or folders, assign each source patient a
 * pseudonym (with the site's local mapping file), fill in clinical forms, then de-identify,
 * encrypt and upload. Modality plugins parse and de-identify the files in their ingest workers
 * (`upload/ingest.ts`); real patient IDs and plaintext never leave this page.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import type { Manifest, ManifestModality } from "@yggdrasil/specs";
import { Button, buttonClasses, DropZone, Select, SelectItem } from "@yggdrasil/ui";
import { ArrowLeft, Download, FilePlus2, FolderOpen, PanelsTopLeft, Upload } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { FileTrigger } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import type { ProjectIndex } from "../data/projectIndex.ts";
import { projectIndexQuery } from "../data/sync.ts";
import { errorMessage } from "../errors.ts";
import { registry } from "../plugins.ts";
import { type Project, projectKeysQuery, projectQuery, sitesQuery } from "../projects/data.ts";
import { deidSecret, ensureDeidSecret } from "../projects/deidSecret.ts";
import { type HostScan, IngestHost } from "../upload/ingest.ts";
import { downloadMapping, type Mapping, MappingError, parseMapping } from "../upload/mapping.ts";
import { PatientCard } from "../upload/PatientCard.tsx";
import { ProgressView, uploadError } from "../upload/ProgressView.tsx";
import {
  addedPatient,
  applyMapping,
  effectiveForm,
  mergeMapping,
  type PlanPatient,
  planFromScan,
  planProblems,
} from "../upload/plan.ts";
import { isAbort } from "../upload/retry.ts";
import { type PatientState, runUpload, type SeriesProgress, UploadRun } from "../upload/run.ts";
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
  files: { id: "upload.files", defaultMessage: "Files" },
  drop: { id: "upload.drop", defaultMessage: "Drop files or folders here." },
  dropLabel: { id: "upload.dropLabel", defaultMessage: "Files to upload" },
  chooseFiles: { id: "upload.chooseFiles", defaultMessage: "Choose files" },
  chooseFolder: { id: "upload.chooseFolder", defaultMessage: "Choose a folder" },
  clearFiles: { id: "upload.clearFiles", defaultMessage: "Clear files" },
  scanning: { id: "upload.scanning", defaultMessage: "Reading the files…" },
  noIngest: {
    id: "upload.noIngest",
    defaultMessage:
      "This version of the app cannot read files of this project's modalities. You can still add patients with their clinical forms.",
  },
  patients: { id: "upload.patients", defaultMessage: "Patients" },
  importMapping: { id: "upload.importMapping", defaultMessage: "Import mapping file" },
  downloadMapping: { id: "upload.downloadMapping", defaultMessage: "Download mapping file" },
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
  upload: { id: "upload.upload", defaultMessage: "Upload" },
  fixProblems: {
    id: "upload.fixProblems",
    defaultMessage: "Fix the marked fields before uploading.",
  },
  noSecret: {
    id: "upload.noSecret",
    defaultMessage:
      "The project has no de-identification key yet. A project admin creates it by uploading first.",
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

const summaryMessage = defineMessage<{ files: number; series: number; patients: number }>({
  id: "upload.summary",
  defaultMessage:
    "{files, plural, one {# file} other {# files}}: {series, plural, one {# series} other {# series}} of {patients, plural, one {# patient} other {# patients}}.",
});
const unrecognizedMessage = defineMessage<{ count: number; names: string }>({
  id: "upload.unrecognized",
  defaultMessage:
    "{count, plural, one {# file is} other {# files are}} not of a format this project accepts: {names}",
});
const rejectedMessage = defineMessage<{ count: number; names: string }>({
  id: "upload.rejected",
  defaultMessage: "{count, plural, one {# file} other {# files}} could not be read: {names}",
});
const mappingErrorMessage = defineMessage<{ line: number }>({
  id: "upload.mappingError",
  defaultMessage: "The mapping file is not valid (line {line}). Expected CSV: real_id, pseudonym.",
});
const mappingLoadedMessage = defineMessage<{ count: number }>({
  id: "upload.mappingLoaded",
  defaultMessage: "Mapping file read: {count, plural, one {# patient} other {# patients}}.",
});

type Phase = "edit" | "running" | "stopped" | "done";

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
      <p role="alert" className="mx-auto max-w-3xl text-sm">
        <FormattedMessage {...messages.notFound} />
      </p>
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
  const manifest = useMemo(
    () => (opened.data ? (JSON.parse(opened.data.text) as Manifest) : undefined),
    [opened.data],
  );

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
  } else if (!manifest || !sites.data || !index.data) {
    body = (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  } else {
    body = <Uploader project={project} manifest={manifest} sites={sites.data} index={index.data} />;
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
}

function Uploader({ project, manifest, sites, index }: UploaderProps) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const membership = project.membership;
  const fixedSite = membership?.siteId ?? undefined;
  const [siteId, setSiteId] = useState<string | undefined>(
    fixedSite ?? (sites.length === 1 ? sites[0]?.id : undefined),
  );
  const entries = useMemo(
    () => new Map<string, ManifestModality>(manifest.modalities.map((entry) => [entry.id, entry])),
    [manifest],
  );
  const form = manifest.structure?.clinicalForm ?? [];
  const host = useMemo(() => new IngestHost(registry, manifest.modalities), [manifest]);
  useEffect(() => () => host.dispose(), [host]);

  const [files, setFiles] = useState<File[]>([]);
  const [scan, setScan] = useState<HostScan | undefined>();
  const [scanning, setScanning] = useState(false);
  const [notice, setNotice] = useState<{ text: string; alert: boolean } | undefined>();
  const [patients, setPatients] = useState<PlanPatient[]>([]);
  const [mapping, setMapping] = useState<Mapping>(new Map());
  const [showProblems, setShowProblems] = useState(false);
  const [phase, setPhase] = useState<Phase>("edit");
  const [series, setSeries] = useState<ReadonlyMap<string, SeriesProgress>>(new Map());
  const [patientStates, setPatientStates] = useState<
    ReadonlyMap<string, { state: PatientState; error?: unknown }>
  >(new Map());
  const [failed, setFailed] = useState(0);
  const run = useRef(new UploadRun());
  const controller = useRef<AbortController | undefined>(undefined);

  // Leaving the page stops a running upload: warn first.
  useEffect(() => {
    if (phase !== "running") return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [phase]);
  useEffect(() => () => controller.current?.abort(), []);

  async function addFiles(added: readonly File[]) {
    if (added.length === 0) return;
    const all = [...files, ...added];
    setFiles(all);
    setScanning(true);
    setNotice(undefined);
    try {
      const result = await host.scan(all);
      setScan(result);
      setPatients((previous) => applyMapping(planFromScan(result.series, previous), mapping));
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
    setPatients((previous) => planFromScan([], previous));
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

  const problems = planProblems(patients, index, siteId, form, registry);
  const problemsOf = (key: string) =>
    showProblems ? problems.filter((p) => p.patient === key).map((p) => p.code) : [];

  async function start() {
    setShowProblems(true);
    if (!siteId || problems.length > 0) return;
    setNotice(undefined);
    const canCreate = !!membership?.permissions.includes("manifest.edit");
    let secret: Uint8Array | null;
    try {
      secret = canCreate
        ? await ensureDeidSecret(queryClient, project.id)
        : await deidSecret(queryClient, project.id);
    } catch (error) {
      setNotice({ text: errorMessage(intl, error), alert: true });
      return;
    }
    if (!secret) {
      setNotice({ text: intl.formatMessage(messages.noSecret), alert: true });
      return;
    }
    const abort = new AbortController();
    controller.current = abort;
    setPhase("running");
    setFailed(0);
    const plan = patients.map((patient) => ({ ...patient, form: effectiveForm(patient, index) }));
    try {
      const result = await runUpload(
        plan,
        run.current,
        {
          projectId: project.id,
          siteId,
          entries,
          index,
          host,
          uidSecret: secret,
          refreshKeys: async () => {
            await queryClient.fetchQuery({ ...projectKeysQuery(project.id), staleTime: 0 });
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
    } catch (error) {
      setPhase("stopped");
      if (!isAbort(error) && !abort.signal.aborted) {
        setNotice({ text: uploadError(intl, error), alert: true });
      }
    } finally {
      controller.current = undefined;
      await queryClient.invalidateQueries({ queryKey: projectIndexQuery(project.id).queryKey });
    }
  }

  function reset() {
    host.dispose();
    run.current = new UploadRun();
    setFiles([]);
    setScan(undefined);
    setPatients([]);
    setSeries(new Map());
    setPatientStates(new Map());
    setShowProblems(false);
    setPhase("edit");
  }

  const fileCount = files.length;
  const seriesCount = scan?.series.length ?? 0;
  const editing = phase === "edit";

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

      {editing && (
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
                <FileTrigger
                  allowsMultiple
                  onSelect={(list) => void addFiles(list ? [...list] : [])}
                >
                  <Button data-guide="upload-choose-files">
                    <FilePlus2 aria-hidden />
                    <FormattedMessage {...messages.chooseFiles} />
                  </Button>
                </FileTrigger>
                <FileTrigger
                  acceptDirectory
                  onSelect={(list) => void addFiles(list ? [...list] : [])}
                >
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
          {scanning && (
            <p role="status" className="text-sm text-fg-muted">
              <FormattedMessage {...messages.scanning} />
            </p>
          )}
          {scan && !scanning && (
            <div className="flex flex-col gap-1 text-sm" data-guide="upload-scan">
              <p role="status">
                {intl.formatMessage(summaryMessage, {
                  files: fileCount,
                  series: seriesCount,
                  patients: patients.filter((patient) => patient.studies.length > 0).length,
                })}
              </p>
              {scan.unrecognized.length > 0 && (
                <p className="text-warn-fg" data-guide="upload-unrecognized">
                  {intl.formatMessage(unrecognizedMessage, {
                    count: scan.unrecognized.length,
                    names: names(scan.unrecognized),
                  })}
                </p>
              )}
              {scan.rejected.length > 0 && (
                <p className="text-warn-fg" data-guide="upload-rejected">
                  {intl.formatMessage(rejectedMessage, {
                    count: scan.rejected.length,
                    names: names(scan.rejected.map(({ file }) => file)),
                  })}
                </p>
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
              downloadMapping(mergeMapping(mapping, patients), `${project.slug}-mapping.csv`)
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
        </p>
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
            {patients.length === 0 && (
              <p className="text-sm text-fg-muted">
                <FormattedMessage {...messages.noPatients} />
              </p>
            )}
            {patients.map((patient) => (
              <PatientCard
                key={patient.key}
                patient={patient}
                index={index}
                entries={entries}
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
        ) : (
          <ProgressView patients={patients} series={series} patientStates={patientStates} />
        )}
      </section>

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        {editing && (
          <Button
            variant="primary"
            onPress={() => void start()}
            isDisabled={scanning || patients.length === 0}
            data-guide="upload-start"
          >
            <Upload aria-hidden />
            <FormattedMessage {...messages.upload} />
          </Button>
        )}
        {phase === "running" && (
          <Button onPress={() => controller.current?.abort()} data-guide="upload-cancel">
            <FormattedMessage {...messages.cancel} />
          </Button>
        )}
        {phase === "stopped" && (
          <Button variant="primary" onPress={() => void start()} data-guide="upload-resume">
            <FormattedMessage {...messages.resume} />
          </Button>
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
          {phase === "running" && <FormattedMessage {...messages.leave} />}
          {phase === "stopped" &&
            (failed > 0 ? (
              <FormattedMessage {...messages.failedSome} />
            ) : (
              <FormattedMessage {...messages.cancelled} />
            ))}
          {phase === "done" && <FormattedMessage {...messages.done} />}
        </p>
      </div>
    </div>
  );
}
