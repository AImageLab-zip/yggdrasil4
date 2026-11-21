/**
 * The mark of a series whose upload stopped short (fewer complete images than it stated): the
 * reader's queue leaves it out until its last image arrives.
 */
import { Badge } from "@yggdrasil/ui";
import { defineMessage, defineMessages, useIntl } from "react-intl";
import { incompleteUpload, type SeriesEntry } from "../data/projectIndex.ts";

const messages = defineMessages({
  incomplete: { id: "workspace.incomplete.badge", defaultMessage: "Incomplete" },
});

const countMessage = defineMessage<{ count: number; expected: number }>({
  id: "workspace.incomplete.count",
  defaultMessage: "{count} of {expected, plural, one {# image} other {# images}} uploaded",
});

/** "24 of 133 images uploaded", for a series whose upload stopped short. */
export function useIncompleteText(): (
  series: Pick<SeriesEntry, "assetCount" | "expectedAssets">,
) => string | undefined {
  const intl = useIntl();
  return (series) =>
    incompleteUpload(series)
      ? intl.formatMessage(countMessage, {
          count: series.assetCount,
          expected: series.expectedAssets ?? 0,
        })
      : undefined;
}

/** A warning mark on a series whose upload stopped short; nothing otherwise. */
export function IncompleteBadge({
  series,
}: {
  readonly series: Pick<SeriesEntry, "assetCount" | "expectedAssets">;
}) {
  const intl = useIntl();
  const text = useIncompleteText()(series);
  if (!text) return null;
  return (
    <Badge tone="warn" title={text} className="shrink-0" data-guide="series-incomplete">
      {intl.formatMessage(messages.incomplete)}
      <span className="sr-only">{`: ${text}`}</span>
    </Badge>
  );
}
