/**
 * "Run on every patient" (or study, or series): a processor on every item of its input level that
 * holds a series of its modalities, as jobs of at most `BULK_JOB_TARGETS` targets in one site
 * each (`bulkJobs`). Each job is created as a manual run's is (`runJob`: the inputs' keys granted,
 * the parameters sealed, the statement signed), one after the other; the dialog counts them and
 * stops at the first failure, which names the jobs left. Running again queues every job again:
 * a processor's new results replace its earlier proposals on the same task and target.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProcessorDescriptor } from "@yggdrasil/specs";
import { Button, Dialog, Modal } from "@yggdrasil/ui";
import { Play } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { projectIndexQuery } from "../data/sync.ts";
import { errorMessage } from "../errors.ts";
import type { Project } from "../projects/data.ts";
import { type Processor, runJob } from "./api.ts";
import { bulkJobs } from "./bulk.ts";
import { ParametersForm } from "./ParametersForm.tsx";
import { initialValues, parameterForm, parameterProblems } from "./parameters.ts";

const messages = defineMessages({
  counting: { id: "processors.runAll.counting", defaultMessage: "Counting the items…" },
  nothing: {
    id: "processors.runAll.nothing",
    defaultMessage: "No item of the project holds a series this processor reads.",
  },
  again: {
    id: "processors.runAll.again",
    defaultMessage:
      "Items it already ran on get its results again, which replace its earlier proposals.",
  },
  missing: { id: "processors.runAll.missing", defaultMessage: "Fix the parameters first." },
  run: { id: "processors.runAll.submit", defaultMessage: "Run" },
  stop: { id: "processors.runAll.stop", defaultMessage: "Stop" },
  close: { id: "processors.runAll.close", defaultMessage: "Close" },
});

type Level = ProcessorDescriptor["inputs"]["level"];

const openMessage = defineMessage<{ level: Level }>({
  id: "processors.runAll.open",
  defaultMessage: "Run on every {level, select, patient {patient} study {study} other {series}}",
});
const titleMessage = defineMessage<{ name: string; level: Level }>({
  id: "processors.runAll.title",
  defaultMessage:
    "Run {name} on every {level, select, patient {patient} study {study} other {series}}",
});
const planMessage = defineMessage<{ targets: number; jobs: number; level: Level }>({
  id: "processors.runAll.plan",
  defaultMessage:
    "{targets, plural, one {# {level, select, patient {patient} study {study} other {series}}} other {# {level, select, patient {patients} study {studies} other {series}}}} with a series this processor reads, in {jobs, plural, one {# job} other {# jobs}}.",
});
const progressMessage = defineMessage<{ done: number; jobs: number }>({
  id: "processors.runAll.progress",
  defaultMessage: "{done} of {jobs, plural, one {# job} other {# jobs}} queued.",
});
const doneMessage = defineMessage<{ jobs: number }>({
  id: "processors.runAll.done",
  defaultMessage:
    "{jobs, plural, one {# job} other {# jobs}} queued. Follow them in the jobs list; the results appear once the processor finishes.",
});
const failedMessage = defineMessage<{ at: number; jobs: number; error: string }>({
  id: "processors.runAll.failed",
  defaultMessage:
    "Job {at} of {jobs} could not be queued: {error}. The jobs before it are queued; run again to queue them all.",
});

type State =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly done: number }
  | { readonly kind: "done"; readonly done: number }
  | { readonly kind: "failed"; readonly at: number; readonly error: unknown };

export function runAllLabel(
  intl: ReturnType<typeof useIntl>,
  descriptor: Pick<ProcessorDescriptor, "inputs">,
): string {
  return intl.formatMessage(openMessage, { level: descriptor.inputs.level });
}

export function RunAllDialog({
  project,
  processor,
  descriptor,
  onClose,
}: {
  project: Project;
  processor: Processor;
  descriptor: ProcessorDescriptor;
  onClose: () => void;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const index = useQuery(projectIndexQuery(project.id));
  const jobs = useMemo(
    () => (index.data ? bulkJobs(index.data, descriptor) : []),
    [index.data, descriptor],
  );
  const targets = jobs.reduce((sum, job) => sum + job.length, 0);
  const form = useMemo(() => parameterForm(descriptor.parameters), [descriptor]);
  const [values, setValues] = useState<Record<string, unknown>>(() => initialValues(form));
  const [jsonValid, setJsonValid] = useState(true);
  const [tried, setTried] = useState(false);
  const [state, setState] = useState<State>({ kind: "idle" });
  const stopped = useRef(false);
  const problems = parameterProblems(form, values);
  const level = descriptor.inputs.level;

  const start = async () => {
    setTried(true);
    if (problems.size > 0 || !jsonValid || jobs.length === 0) return;
    stopped.current = false;
    let done = 0;
    setState({ kind: "running", done });
    for (const job of jobs) {
      if (stopped.current) break;
      try {
        await runJob(queryClient, project.id, processor, job, values);
      } catch (error) {
        setState({ kind: "failed", at: done + 1, error });
        return;
      }
      done += 1;
      setState({ kind: "running", done });
    }
    setState({ kind: "done", done });
    await queryClient.invalidateQueries({ queryKey: ["projects", project.id, "jobs"] });
  };

  const running = state.kind === "running";
  return (
    <Modal
      isOpen
      isDismissable={!running}
      onOpenChange={(open) => !open && !running && onClose()}
      data-guide="run-all-dialog"
    >
      <Dialog
        title={intl.formatMessage(titleMessage, { name: descriptor.name, level })}
        className="max-w-lg"
      >
        <div className="flex flex-col gap-4">
          {index.isPending ? (
            <p role="status" className="text-sm text-fg-muted">
              <FormattedMessage {...messages.counting} />
            </p>
          ) : index.isError ? (
            <p role="alert" className="text-sm text-error-fg">
              {errorMessage(intl, index.error)}
            </p>
          ) : jobs.length === 0 ? (
            <p className="text-sm" data-guide="run-all-nothing">
              <FormattedMessage {...messages.nothing} />
            </p>
          ) : (
            <>
              <p className="text-sm" data-guide="run-all-plan">
                <FormattedMessage {...planMessage} values={{ targets, jobs: jobs.length, level }} />
              </p>
              <p className="text-xs text-fg-muted">
                <FormattedMessage {...messages.again} />
              </p>
            </>
          )}
          {state.kind === "idle" && (
            <ParametersForm
              form={form}
              values={values}
              onChange={setValues}
              problems={problems}
              showProblems={tried}
              onJsonValid={setJsonValid}
            />
          )}
          {tried && state.kind === "idle" && (problems.size > 0 || !jsonValid) && (
            <p role="alert" className="text-sm text-error-fg">
              <FormattedMessage {...messages.missing} />
            </p>
          )}
          {running && (
            <p role="status" className="text-sm" data-guide="run-all-progress">
              <FormattedMessage
                {...progressMessage}
                values={{ done: state.done, jobs: jobs.length }}
              />
            </p>
          )}
          {state.kind === "done" && (
            <p role="status" className="text-sm text-ok-fg" data-guide="run-all-done">
              <FormattedMessage {...doneMessage} values={{ jobs: state.done }} />
            </p>
          )}
          {state.kind === "failed" && (
            <p role="alert" className="text-sm text-error-fg" data-guide="run-all-failed">
              {intl.formatMessage(failedMessage, {
                at: state.at,
                jobs: jobs.length,
                error: errorMessage(intl, state.error),
              })}
            </p>
          )}
          <div className="flex justify-end gap-2">
            {running ? (
              <Button variant="ghost" onPress={() => (stopped.current = true)}>
                <FormattedMessage {...messages.stop} />
              </Button>
            ) : (
              <Button variant="ghost" onPress={onClose}>
                <FormattedMessage {...messages.close} />
              </Button>
            )}
            {(state.kind === "idle" || state.kind === "failed") && (
              <Button
                variant="primary"
                isDisabled={jobs.length === 0}
                onPress={() => void start()}
                data-guide="run-all-submit"
              >
                <Play aria-hidden />
                <FormattedMessage {...messages.run} />
              </Button>
            )}
          </div>
        </div>
      </Dialog>
    </Modal>
  );
}
