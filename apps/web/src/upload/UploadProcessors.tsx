/**
 * Before an upload: the processors that run on the new data (spec §10, the on-upload trigger),
 * named after their verified descriptors, or, for an uploader without `jobs.run`, a warning that
 * they will not start (`processors/trigger.ts` starts them once the upload is over). Processors
 * that read annotations (stacked, contracts 1.34.0) are listed apart: they wait for them.
 */
import { useQuery } from "@tanstack/react-query";
import type { Manifest } from "@yggdrasil/specs";
import { Cpu, TriangleAlert } from "lucide-react";
import { defineMessage, useIntl } from "react-intl";
import { processorsQuery } from "../processors/api.ts";
import { requiredInputs } from "../processors/descriptor.ts";
import { registeredName, useVerifiedDescriptors } from "../processors/names.tsx";
import { onUploadProcessors } from "../processors/trigger.ts";
import type { Project } from "../projects/data.ts";

const willRun = defineMessage<{ names: string; count: number }>({
  id: "upload.processors.willRun",
  defaultMessage: "Runs on upload: {names}.",
});
const wontRun = defineMessage<{ names: string; count: number }>({
  id: "upload.processors.wontRun",
  defaultMessage: "{names}: {count, plural, one {needs} other {need}} an admin to run.",
});

const waits = defineMessage<{ names: string; count: number }>({
  id: "upload.processors.waits",
  defaultMessage:
    "{names}: {count, plural, one {starts} other {start}} once other tasks are annotated.",
});

export function UploadProcessors({ project, manifest }: { project: Project; manifest: Manifest }) {
  const intl = useIntl();
  const processors = useQuery(processorsQuery(project.id));
  const verified = useVerifiedDescriptors(project.id);
  // A descriptor that does not check is reported once the upload is over; one that checks but
  // takes no upload trigger starts nothing. One that reads annotations (stacked processors)
  // waits for them.
  const automatic = onUploadProcessors(processors.data ?? [], manifest).filter(
    (processor) => verified.get(processor.id)?.triggers.includes("on-upload") !== false,
  );
  const stacked = (processor: (typeof automatic)[number]) => {
    const descriptor = verified.get(processor.id);
    return descriptor !== undefined && requiredInputs(descriptor).length > 0;
  };
  const running = automatic.filter((processor) => !stacked(processor));
  const waiting = automatic.filter(stacked);
  const waitingNote = waiting.length > 0 && (
    <p
      className="flex items-start gap-2 rounded-control border border-line p-2 text-sm"
      data-guide="upload-processors-waiting"
    >
      <Cpu aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
      <span>
        {intl.formatMessage(waits, {
          names: intl.formatList(
            waiting.map((processor) => registeredName(intl, verified, processor)),
            { type: "conjunction" },
          ),
          count: waiting.length,
        })}
      </span>
    </p>
  );
  if (running.length === 0) return waitingNote || null;
  const names = intl.formatList(
    running.map((processor) => registeredName(intl, verified, processor)),
    { type: "conjunction" },
  );
  const count = running.length;
  if (!project.membership?.permissions.includes("jobs.run")) {
    return (
      <p
        className="flex items-start gap-2 rounded-control border border-warn/40 bg-warn/10 p-2 text-sm"
        data-guide="upload-processors-not-allowed"
      >
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warn-fg" />
        <span>{intl.formatMessage(wontRun, { names, count })}</span>
      </p>
    );
  }
  return (
    <>
      <p
        className="flex items-start gap-2 rounded-control border border-line p-2 text-sm"
        data-guide="upload-processors"
      >
        <Cpu aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
        <span>{intl.formatMessage(willRun, { names, count })}</span>
      </p>
      {waitingNote}
    </>
  );
}
