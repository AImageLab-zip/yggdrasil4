/**
 * A project's jobs (spec §10): status, progress and log lines, the latter decrypted in the crypto
 * worker (processors seal them to the epoch key). Open jobs are polled; their creator, or an admin,
 * can cancel them.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, type BadgeTone, Button, EmptyState, ProgressBar } from "@yggdrasil/ui";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedDate,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { errorMessage } from "../errors.ts";
import type { Project } from "../projects/data.ts";
import {
  cancelJob,
  descriptorOf,
  type Job,
  type JobStatus,
  jobLogQuery,
  jobParametersQuery,
  jobQuery,
  jobsQuery,
  OPEN_JOBS,
  type Processor,
  processorsQuery,
} from "./api.ts";

const messages = defineMessages({
  title: { id: "processors.jobs.title", defaultMessage: "Jobs" },
  none: { id: "processors.jobs.none", defaultMessage: "No jobs yet." },
  noneNext: {
    id: "processors.jobs.noneNext",
    defaultMessage:
      "Run a processor on an item from the workspace; processors that run on upload start once data is uploaded.",
  },
  loading: { id: "processors.jobs.loading", defaultMessage: "Loading the jobs…" },
  details: { id: "processors.jobs.details", defaultMessage: "Details" },
  cancel: { id: "processors.jobs.cancel", defaultMessage: "Cancel the job" },
  progress: { id: "processors.jobs.progress", defaultMessage: "Progress" },
  log: { id: "processors.jobs.log", defaultMessage: "Log" },
  noLog: { id: "processors.jobs.noLog", defaultMessage: "No log lines yet." },
  failure: { id: "processors.jobs.failure", defaultMessage: "Failure" },
  unreadable: {
    id: "processors.jobs.unreadable",
    defaultMessage: "This line cannot be decrypted.",
  },
  decrypting: { id: "processors.jobs.decrypting", defaultMessage: "Decrypting the log…" },
  unknownProcessor: { id: "processors.jobs.unknownProcessor", defaultMessage: "Unknown processor" },
  parameters: { id: "processors.jobs.parameters", defaultMessage: "Parameters" },
  noParameters: { id: "processors.jobs.noParameters", defaultMessage: "None." },
});

const parametersMismatch = defineMessage<{ count: number }>({
  id: "processors.jobs.parametersMismatch",
  defaultMessage:
    "{count, plural, one {# result states} other {# results state}} other parameters than this job's: they cannot be traced to it.",
});

const statusMessages = defineMessages({
  queued: { id: "processors.job.queued", defaultMessage: "Queued" },
  claimed: { id: "processors.job.claimed", defaultMessage: "Claimed" },
  running: { id: "processors.job.running", defaultMessage: "Running" },
  uploading: { id: "processors.job.uploading", defaultMessage: "Uploading" },
  succeeded: { id: "processors.job.succeeded", defaultMessage: "Succeeded" },
  failed: { id: "processors.job.failed", defaultMessage: "Failed" },
  expired: { id: "processors.job.expired", defaultMessage: "Expired" },
  cancelled: { id: "processors.job.cancelled", defaultMessage: "Cancelled" },
}) satisfies Record<JobStatus, MessageDescriptor>;

const statusTones: Record<JobStatus, BadgeTone> = {
  queued: "info",
  claimed: "info",
  running: "info",
  uploading: "info",
  succeeded: "ok",
  failed: "error",
  expired: "warn",
  cancelled: "neutral",
};

const targetsMessage = defineMessage<{ count: number; kind: string }>({
  id: "processors.jobs.targets",
  defaultMessage:
    "{count, plural, one {# {kind, select, patient {patient} study {study} other {series}}} other {# {kind, select, patient {patients} study {studies} other {series}}}}",
});
const inputsMessage = defineMessage<{ inputs: number; granted: number }>({
  id: "processors.jobs.inputs",
  defaultMessage: "{inputs, plural, one {# input} other {# inputs}}, {granted} granted",
});
const outputsMessage = defineMessage<{ count: number }>({
  id: "processors.jobs.outputs",
  defaultMessage: "{count, plural, =0 {No outputs} one {# output} other {# outputs}}",
});
const lineMessage = defineMessage<{ level: string; message: string }>({
  id: "processors.jobs.line",
  defaultMessage: "{level}: {message}",
});

export function JobStatusBadge({ status }: { status: JobStatus }) {
  return (
    <Badge tone={statusTones[status]} data-guide="job-status" data-status={status}>
      <FormattedMessage {...statusMessages[status]} />
    </Badge>
  );
}

function JobDetails({ project, job, userId }: { project: Project; job: Job; userId: string }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const detail = useQuery(jobQuery(project.id, job.id));
  // Until the detail arrives (the queries wait for it), the list's row stands in for it.
  const shown = detail.data ?? {
    ...job,
    inputs: [],
    error: null,
    parameters: null,
    statedParametersHashes: [],
  };
  const log = useQuery({
    ...jobLogQuery(project.id, shown),
    enabled: detail.data !== undefined,
  });
  const parameters = useQuery({
    ...jobParametersQuery(project.id, shown),
    enabled: detail.data !== undefined,
  });
  const cancel = useMutation({ mutationFn: () => cancelJob(queryClient, project.id, job.id) });
  const permissions = project.membership?.permissions ?? [];
  const mine = job.createdBy === userId;
  const canCancel =
    OPEN_JOBS.has(job.status) &&
    ((mine && permissions.includes("jobs.run")) || permissions.includes("processors.manage"));
  const data = detail.data;
  return (
    <div className="flex flex-col gap-3 border-t border-line pt-3" data-guide="job-details">
      {data && (
        <p className="text-sm text-fg-muted">
          {intl.formatMessage(inputsMessage, {
            inputs: data.inputs.length,
            granted: data.inputs.filter((input) => input.granted).length,
          })}
          {" · "}
          {intl.formatMessage(outputsMessage, { count: data.outputs.length })}
        </p>
      )}
      {data && (parameters.data || parameters.isError) && (
        <div className="flex flex-col gap-1" data-guide="job-parameters">
          <h4 className="text-xs font-semibold">
            <FormattedMessage {...messages.parameters} />
          </h4>
          {parameters.isError ? (
            <p role="alert" className="text-sm text-error-fg">
              {errorMessage(intl, parameters.error)}
            </p>
          ) : parameters.data?.text ? (
            <pre className="max-h-32 overflow-auto rounded-control bg-subtle p-2 font-mono text-xs whitespace-pre-wrap break-words">
              {parameters.data.text}
            </pre>
          ) : (
            <p className="text-sm text-fg-muted">
              <FormattedMessage {...messages.noParameters} />
            </p>
          )}
          {parameters.data && parameters.data.mismatched > 0 && (
            <p role="alert" className="text-sm text-error-fg" data-guide="job-parameters-mismatch">
              {intl.formatMessage(parametersMismatch, { count: parameters.data.mismatched })}
            </p>
          )}
        </div>
      )}
      {log.data?.progress !== undefined && (
        <ProgressBar
          label={intl.formatMessage(messages.progress)}
          value={log.data.progress * 100}
          showValue
          data-guide="job-progress"
        />
      )}
      <div className="flex flex-col gap-1">
        <h4 className="text-xs font-semibold">
          <FormattedMessage {...messages.log} />
        </h4>
        {log.isPending && detail.data ? (
          <p role="status" className="text-sm text-fg-muted">
            <FormattedMessage {...messages.decrypting} />
          </p>
        ) : log.isError ? (
          <p role="alert" className="text-sm text-error-fg">
            {errorMessage(intl, log.error)}
          </p>
        ) : log.data && log.data.lines.length > 0 ? (
          <ol
            className="flex max-h-64 flex-col gap-0.5 overflow-auto rounded-control bg-subtle p-2 font-mono text-xs"
            data-guide="job-log"
          >
            {log.data.lines.map(({ seq, time, opened }) => (
              <li key={seq} className="flex gap-2" data-guide="job-log-line">
                <span className="shrink-0 text-fg-muted">
                  <FormattedDate value={time} timeStyle="medium" />
                </span>
                <span className="min-w-0 break-words">
                  {"entry" in opened
                    ? intl.formatMessage(lineMessage, {
                        level: opened.entry.level,
                        message: opened.entry.message,
                      })
                    : intl.formatMessage(messages.unreadable)}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-fg-muted">
            <FormattedMessage {...messages.noLog} />
          </p>
        )}
      </div>
      {log.data?.error && (
        <p role="alert" className="text-sm text-error-fg" data-guide="job-error">
          <FormattedMessage {...messages.failure} />:{" "}
          {"entry" in log.data.error
            ? log.data.error.entry.message
            : intl.formatMessage(messages.unreadable)}
        </p>
      )}
      {canCancel && (
        <Button
          className="self-start"
          onPress={() => cancel.mutate()}
          isPending={cancel.isPending}
          data-guide="job-cancel"
        >
          <FormattedMessage {...messages.cancel} />
        </Button>
      )}
      {cancel.error && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, cancel.error)}
        </p>
      )}
    </div>
  );
}

function processorName(intl: ReturnType<typeof useIntl>, processor: Processor | undefined) {
  return processor ? descriptorOf(processor).name : intl.formatMessage(messages.unknownProcessor);
}

export function JobsPanel({ project, userId }: { project: Project; userId: string }) {
  const intl = useIntl();
  const jobs = useQuery(jobsQuery(project.id));
  const processors = useQuery(processorsQuery(project.id));
  const [open, setOpen] = useState<string | null>(null);
  const byId = new Map((processors.data ?? []).map((p) => [p.id, p]));
  const items = jobs.data?.items ?? [];
  return (
    <section className="flex flex-col gap-3" data-guide="jobs-panel">
      <h2 className="text-lg font-semibold">
        <FormattedMessage {...messages.title} />
      </h2>
      {jobs.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, jobs.error)}
        </p>
      )}
      {jobs.isPending ? (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      ) : items.length === 0 ? (
        <EmptyState
          size="compact"
          title={<FormattedMessage {...messages.none} />}
          description={<FormattedMessage {...messages.noneNext} />}
          data-guide="jobs-empty"
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((job) => {
            const expanded = open === job.id;
            const kind = job.targets[0]?.kind ?? "series";
            return (
              <li
                key={job.id}
                className="flex flex-col gap-2 rounded-control border border-line p-3"
                data-guide="job-row"
                data-job={job.id}
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Button
                    variant="ghost"
                    onPress={() => setOpen(expanded ? null : job.id)}
                    aria-expanded={expanded}
                    data-guide="job-toggle"
                  >
                    {expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                    <span className="font-medium">
                      {processorName(intl, byId.get(job.processor))}
                    </span>
                  </Button>
                  <span className="text-sm text-fg-muted">
                    <FormattedDate value={job.created} dateStyle="medium" timeStyle="short" />
                  </span>
                  <span className="text-sm">
                    {intl.formatMessage(targetsMessage, { count: job.targets.length, kind })}
                  </span>
                  <span className="flex-1" />
                  <JobStatusBadge status={job.status} />
                </div>
                {expanded && <JobDetails project={project} job={job} userId={userId} />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
