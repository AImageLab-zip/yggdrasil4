/**
 * Where a derived series came from (spec §10, architecture §39): "Derived from {source} by
 * {processor}", from its verified metadata only (the worker opened it after its processor's
 * signature verified and its `derivedFrom` matched the row), with a link to the source. The
 * processor is named from its verified descriptor (`useRegisteredNames`).
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button, Popover, PopoverTrigger } from "@yggdrasil/ui";
import { GitBranch } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import type { ProjectIndex, SeriesEntry } from "../data/projectIndex.ts";
import { processorsQuery } from "../processors/api.ts";
import { useRegisteredNames } from "../processors/names.tsx";

const messages = defineMessages({
  badge: { id: "derived.badge", defaultMessage: "Derived" },
  unavailable: { id: "derived.unavailable", defaultMessage: "a series that is not available" },
  removed: { id: "derived.removed", defaultMessage: "a removed processor" },
  published: { id: "derived.published", defaultMessage: "a processor of the project" },
  open: { id: "derived.open", defaultMessage: "Open the source" },
});
const derivedMessage = defineMessage<{ source: string; processor: string }>({
  id: "derived.from",
  defaultMessage: "Derived from {source} by {processor}",
});

/** A series' name in lists: its description, else its modality entry. */
export function seriesName(entry: SeriesEntry): string {
  return entry.meta.description ?? entry.modality;
}

/** The processor that wrote derived series, named from its verified descriptor. */
export function useDerivedNames(projectId: string, enabled = true): (id: string) => string {
  const intl = useIntl();
  const processors = useQuery({ ...processorsQuery(projectId), enabled });
  const named = useRegisteredNames(projectId, enabled);
  return (id) => {
    // A visitor of a demo project lists no processors (spec §9): the project published it.
    if (!enabled) return intl.formatMessage(messages.published);
    const processor = processors.data?.find((p) => p.id === id);
    return processor ? named(processor) : intl.formatMessage(messages.removed);
  };
}

/** The worklist's mark of a derived series, with its provenance as the accessible text. */
export function DerivedBadge({
  index,
  entry,
  processorName,
}: {
  index: ProjectIndex;
  entry: SeriesEntry;
  processorName: (id: string) => string;
}) {
  const intl = useIntl();
  const from = entry.meta.derivedFrom;
  if (!from) return null;
  const source = index.series.get(from.series);
  const text = intl.formatMessage(derivedMessage, {
    source: source ? seriesName(source) : intl.formatMessage(messages.unavailable),
    processor: processorName(from.processor),
  });
  return (
    // An icon only, so the series' name keeps the row's room; the provenance is its tooltip.
    <span
      className="inline-flex shrink-0 items-center rounded-control border border-border p-0.5 text-fg-muted"
      title={text}
      data-guide="worklist-derived"
    >
      <GitBranch aria-hidden className="size-3" />
      <span className="sr-only">{text}</span>
    </span>
  );
}

/**
 * The open series' provenance in the workspace, linking to its source when the index has it.
 * `collapsed` (a crowded top bar) shows a "Derived" button, named by the provenance, that opens
 * it in a popover.
 */
export function DerivedFrom({
  projectId,
  index,
  entry,
  visitor = false,
  collapsed = false,
}: {
  projectId: string;
  index: ProjectIndex;
  entry: SeriesEntry;
  /** A visitor of a demo project, which lists no processors. */
  visitor?: boolean;
  collapsed?: boolean;
}) {
  const processorName = useDerivedNames(projectId, !visitor);
  const intl = useIntl();
  const from = entry.meta.derivedFrom;
  if (!from) return null;
  const source = index.series.get(from.series);
  const text = intl.formatMessage(derivedMessage, {
    source: source ? seriesName(source) : intl.formatMessage(messages.unavailable),
    processor: processorName(from.processor),
  });
  const link = source && (
    <Link
      to="/projects/$projectId/workspace"
      params={{ projectId }}
      search={{ item: source.id }}
      className="shrink-0 rounded-control leading-6 underline outline-none focus-visible:focus-ring"
      data-guide="workspace-derived-source"
    >
      <FormattedMessage {...messages.open} />
    </Link>
  );
  if (collapsed) {
    return (
      <span className="flex shrink-0" data-guide="workspace-derived">
        <PopoverTrigger>
          <Button variant="ghost" aria-label={text}>
            <GitBranch aria-hidden />
            <FormattedMessage {...messages.badge} />
          </Button>
          <Popover aria-label={text} placement="bottom start">
            <p className="text-sm">{text}</p>
            {link && <span className="text-sm">{link}</span>}
          </Popover>
        </PopoverTrigger>
      </span>
    );
  }
  return (
    <span
      className="flex min-w-0 items-center gap-1 wrap-break-word text-xs text-fg-muted"
      data-guide="workspace-derived"
    >
      <GitBranch aria-hidden className="size-3 shrink-0" />
      <span className="wrap-break-word">{text}</span>
      {link}
    </span>
  );
}
