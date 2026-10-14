/**
 * The consensus of one task on one target (spec §6, WP-81), under the readers' opinions in review
 * mode: the consensus recorded (its rule, its inputs, whether an opinion changed since) and the one
 * the opinions give now by the task's rule, which a reviewer records. The opinions stay as they
 * are; a reviewer may also pick one of them (`OpinionPick`).
 */
import { useQueryClient } from "@tanstack/react-query";
import { uuidv7 } from "@yggdrasil/crypto";
import type { PluginRegistry } from "@yggdrasil/plugin-api";
import type { ConsensusRule, Task } from "@yggdrasil/specs";
import { Badge, Button, ToggleButton } from "@yggdrasil/ui";
import { type ReactNode, useState } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { errorMessage } from "../errors.ts";
import { FieldRenderer } from "../fields/FieldRenderer.tsx";
import { AuthorBadge, AuthorProblem } from "./Authorship.tsx";
import { deleteAnnotation, type OpenedAnnotation } from "./api.ts";
import {
  answerConsensus,
  inputsOf,
  maskConsensus,
  type RecordConsensus,
  recordConsensus,
  upToDate,
} from "./consensus.ts";
import { apiIo, labelmapSelector, type WorkspaceLabelmaps } from "./labelmaps.ts";
import { statusMessages, statusTones } from "./status.ts";

export const ruleMessages: Readonly<Record<ConsensusRule, MessageDescriptor>> = defineMessages({
  "majority-vote": { id: "consensus.rule.majority", defaultMessage: "Majority vote" },
  median: { id: "consensus.rule.median", defaultMessage: "Median" },
  mean: { id: "consensus.rule.mean", defaultMessage: "Mean" },
  staple: { id: "consensus.rule.staple", defaultMessage: "STAPLE" },
  adjudicator: { id: "consensus.rule.adjudicator", defaultMessage: "Adjudicator's pick" },
});

const messages = defineMessages({
  title: { id: "consensus.title", defaultMessage: "Consensus" },
  none: {
    id: "consensus.none",
    defaultMessage: "No consensus recorded yet.",
  },
  computed: { id: "consensus.computed", defaultMessage: "From the opinions now" },
  tie: {
    id: "consensus.tie",
    defaultMessage: "The opinions give no consensus by this rule (a tie).",
  },
  adjudicate: {
    id: "consensus.adjudicate",
    defaultMessage: "A reviewer picks one opinion: Use as consensus.",
  },
  fewer: {
    id: "consensus.fewer",
    defaultMessage: "A consensus needs submitted opinions.",
  },
  record: { id: "consensus.record", defaultMessage: "Record consensus" },
  update: { id: "consensus.update", defaultMessage: "Update consensus" },
  outdated: {
    id: "consensus.outdated",
    defaultMessage: "The opinions changed since this consensus was recorded.",
  },
  final: {
    id: "consensus.final",
    defaultMessage: "Accepted: this consensus is final.",
  },
  showMask: { id: "consensus.showMask", defaultMessage: "Show in the viewer" },
  noGeometry: {
    id: "consensus.noGeometry",
    defaultMessage: "Open the series in a viewer to combine its masks.",
  },
  pick: { id: "consensus.pick", defaultMessage: "Use as consensus" },
});

const fromMessage = defineMessage<{ readers: string }>({
  id: "consensus.from",
  defaultMessage: "From {readers}",
});
const frameLine = defineMessage<{ frame: number }>({
  id: "consensus.frame",
  defaultMessage: "Frame {frame}",
});
const ruleLine = defineMessage<{ rule: string }>({
  id: "consensus.ruleLine",
  defaultMessage: "Rule: {rule}",
});

export interface ConsensusCardProps {
  projectId: string;
  task: Task;
  /** `task@manifestVersion` of the manifest on screen. */
  taskRef: string;
  target: OpenedAnnotation["row"]["target"];
  rule: ConsensusRule;
  opinions: readonly OpenedAnnotation[];
  consensus: OpenedAnnotation | undefined;
  registry: PluginRegistry;
  canReview: boolean;
  /** Who wrote an annotation, as the opinions list names them. */
  authorOf: (id: string) => string;
  labelmaps?: WorkspaceLabelmaps;
  /** The consensus's own review (status, reason, verdict buttons). */
  review: (item: OpenedAnnotation) => ReactNode;
  onRecorded: () => void;
  /** For masks of video frames (WP-87): the frame this consensus combines. */
  frame?: number;
}

/** Writes a consensus, replacing one recorded by another rule (a rule cannot change). */
async function write(
  queryClient: ReturnType<typeof useQueryClient>,
  input: RecordConsensus,
): Promise<void> {
  const { existing } = input;
  if (existing && existing.row.consensus !== input.rule) {
    await deleteAnnotation(input.projectId, existing.row.id);
    await recordConsensus(queryClient, { ...input, existing: undefined });
    return;
  }
  await recordConsensus(queryClient, input);
}

export function ConsensusCard({
  projectId,
  task,
  taskRef,
  target,
  rule,
  opinions,
  consensus,
  registry,
  canReview,
  authorOf,
  labelmaps,
  review,
  onRecorded,
  frame,
}: ConsensusCardProps) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const type = registry.annotationType(task.type);
  const mask = labelmaps?.tasks.get(task.id);
  const computed = mask ? undefined : answerConsensus(type, task, rule, opinions);
  const geometry = mask ? labelmaps?.geometryOf(target) : undefined;
  const fresh = consensus !== undefined && upToDate(consensus, opinions);
  const accepted = consensus?.row.status === "accepted";
  const sameAnswer =
    consensus?.body !== undefined &&
    computed !== undefined &&
    JSON.stringify(consensus.body) === JSON.stringify(computed);
  const computable =
    rule !== "adjudicator" &&
    opinions.length > 0 &&
    (mask ? geometry != null && (rule === "staple" || rule === "majority-vote") : !!computed);

  const record = async () => {
    setBusy(true);
    setError(null);
    try {
      const inputs = opinions.map(({ row }) => row.id);
      if (mask && geometry) {
        const io = apiIo(queryClient, projectId);
        const { plaintext, segments } = await maskConsensus(io, mask, geometry, rule, opinions);
        const seriesId = opinions[0]?.row.seriesId;
        if (!seriesId) return;
        const stored = await io.write(seriesId, uuidv7(), plaintext);
        await write(queryClient, {
          projectId,
          task: taskRef,
          type: task.type,
          target,
          rule,
          body: mask.type.labelmap.body(stored, segments) as object,
          selector: labelmapSelector(task, frame),
          inputs,
          assets: [stored],
          existing: consensus,
          ...(frame !== undefined && { frame }),
        });
      } else if (computed) {
        await write(queryClient, {
          projectId,
          task: taskRef,
          type: task.type,
          target,
          rule,
          body: computed,
          inputs,
          existing: consensus,
        });
      }
      onRecorded();
    } catch (failure) {
      setError(errorMessage(intl, failure));
    } finally {
      setBusy(false);
    }
  };

  const shown = (body: object | undefined) =>
    body !== undefined && !mask ? (
      <FieldRenderer
        fields={[{ ...task, showIf: undefined, required: false }]}
        values={{ [task.id]: body }}
        onChange={() => {}}
        registry={registry}
        disabled
        density="compact"
      />
    ) : null;

  let now: ReactNode;
  if (rule === "adjudicator") now = <FormattedMessage {...messages.adjudicate} />;
  else if (opinions.length === 0) now = <FormattedMessage {...messages.fewer} />;
  else if (mask && geometry == null) now = <FormattedMessage {...messages.noGeometry} />;
  else if (!mask && computed === undefined) now = <FormattedMessage {...messages.tie} />;

  return (
    <section
      className="flex flex-col gap-2 rounded-control border border-dashed border-line p-2"
      aria-label={intl.formatMessage(messages.title)}
      data-guide="consensus"
      data-task={task.id}
      data-frame={frame}
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <h4 className="font-medium">
          <FormattedMessage {...messages.title} />
        </h4>
        {frame !== undefined && (
          <span className="text-xs" data-guide="consensus-frame">
            {intl.formatMessage(frameLine, { frame: frame + 1 })}
          </span>
        )}
        <span className="text-xs text-fg-muted">
          {intl.formatMessage(ruleLine, { rule: intl.formatMessage(ruleMessages[rule]) })}
        </span>
      </div>
      {consensus ? (
        <div
          className="flex flex-col gap-2"
          data-guide="consensus-recorded"
          data-annotation={consensus.row.id}
        >
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone={statusTones[consensus.row.status]} data-guide="annotation-status">
              {intl.formatMessage(statusMessages[consensus.row.status])}
            </Badge>
            <AuthorBadge item={consensus} />
            {consensus.row.consensus && (
              <span className="text-xs text-fg-muted">
                {intl.formatMessage(ruleMessages[consensus.row.consensus])}
              </span>
            )}
          </div>
          <AuthorProblem item={consensus} review={canReview} />
          {shown(consensus.body)}
          {mask && consensus.body !== undefined && labelmaps && (
            <ToggleButton
              isSelected={labelmaps.shown.has(consensus.row.id)}
              onChange={() => labelmaps.toggle(consensus.row.id)}
              isDisabled={!labelmaps.geometryOf(consensus.row.target)}
              className="self-start px-2 text-xs"
              data-guide="consensus-show-mask"
            >
              <FormattedMessage {...messages.showMask} />
            </ToggleButton>
          )}
          <p className="text-xs text-fg-muted" data-guide="consensus-inputs">
            {intl.formatMessage(fromMessage, {
              readers: intl.formatList(inputsOf(consensus).map(authorOf), { type: "conjunction" }),
            })}
          </p>
          {!fresh && (
            <p className="text-xs text-warning-fg" data-guide="consensus-outdated">
              <FormattedMessage {...messages.outdated} />
            </p>
          )}
          {review(consensus)}
        </div>
      ) : (
        <p className="text-sm text-fg-muted" data-guide="consensus-none">
          <FormattedMessage {...messages.none} />
        </p>
      )}
      {rule !== "adjudicator" &&
        (computed !== undefined || now) &&
        !(fresh && (sameAnswer || mask)) && (
          <div
            className="flex flex-col gap-1 border-t border-line pt-2"
            data-guide="consensus-computed"
          >
            <span className="text-xs font-medium">
              <FormattedMessage {...messages.computed} />
            </span>
            {now ? <p className="text-sm text-fg-muted">{now}</p> : shown(computed)}
          </div>
        )}
      {rule === "adjudicator" && !consensus && <p className="text-sm text-fg-muted">{now}</p>}
      {accepted && (
        <p className="text-xs text-fg-muted">
          <FormattedMessage {...messages.final} />
        </p>
      )}
      {canReview && computable && !accepted && !(fresh && (sameAnswer || mask)) && (
        <Button
          variant="primary"
          className="self-start"
          isDisabled={busy}
          onPress={() => void record()}
          data-guide="consensus-record"
        >
          <FormattedMessage {...(consensus ? messages.update : messages.record)} />
        </Button>
      )}
      {error && (
        <p role="alert" className="text-sm text-error-fg">
          {error}
        </p>
      )}
    </section>
  );
}

/** "Use as consensus" on one opinion: a reviewer's pick (`adjudicator`), replacing any other. */
export function OpinionPick({
  projectId,
  task,
  taskRef,
  item,
  consensus,
  labelmaps,
  onRecorded,
}: {
  projectId: string;
  task: Task;
  taskRef: string;
  item: OpenedAnnotation;
  consensus: OpenedAnnotation | undefined;
  labelmaps?: WorkspaceLabelmaps;
  onRecorded: () => void;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked =
    consensus?.row.consensus === "adjudicator" &&
    inputsOf(consensus).length === 1 &&
    inputsOf(consensus)[0] === item.row.id &&
    consensus.row.modified >= item.row.modified;
  if (item.body === undefined || consensus?.row.status === "accepted") return null;
  const pick = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = item.body as object;
      const mask = labelmaps?.tasks.get(task.id);
      const assets = mask ? [mask.type.labelmap.mask(body as never)] : undefined;
      await write(queryClient, {
        projectId,
        task: taskRef,
        type: task.type,
        target: item.row.target,
        rule: "adjudicator",
        body,
        ...(item.payload?.selector && { selector: item.payload.selector }),
        inputs: [item.row.id],
        assets,
        existing: consensus,
        ...(typeof item.row.frame === "number" && { frame: item.row.frame }),
      });
      onRecorded();
    } catch (failure) {
      setError(errorMessage(intl, failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        className="self-start"
        isDisabled={busy || picked}
        onPress={() => void pick()}
        data-guide="consensus-pick"
      >
        <FormattedMessage {...messages.pick} />
      </Button>
      {error && (
        <p role="alert" className="text-sm text-error-fg">
          {error}
        </p>
      )}
    </>
  );
}
