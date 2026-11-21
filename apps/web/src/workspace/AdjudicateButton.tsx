/**
 * "Next to adjudicate" (spec §12): with the worklist's "Needs consensus" filter, the top bar's way
 * on walks the items waiting for a consensus (`work.ts`), in worklist order, from the one on
 * screen, and opens each with its opinions.
 */
import { Button } from "@yggdrasil/ui";
import { useShortcut } from "@yggdrasil/viewer-shell";
import { ArrowRight } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { NEXT_KEY } from "../annotate/keys.ts";

const messages = defineMessages({
  next: { id: "workspace.adjudicate.next", defaultMessage: "Next to adjudicate" },
  none: { id: "workspace.adjudicate.none", defaultMessage: "Nothing to adjudicate" },
  group: { id: "queue.group", defaultMessage: "Queue" },
});
const countMessage = defineMessage<{ count: number }>({
  id: "workspace.adjudicate.count",
  defaultMessage: "{count, number} to adjudicate",
});

/** The item after `current` in `order`, from the start when `current` is the last or absent. */
export function nextOf(order: readonly string[], current: string | undefined): string | undefined {
  if (order.length === 0) return undefined;
  const at = current === undefined ? -1 : order.indexOf(current);
  return order[(at + 1) % order.length];
}

export function AdjudicateButton({
  order,
  current,
  onOpen,
}: {
  /** The items waiting for a consensus, in worklist order. */
  order: readonly string[];
  /** The worklist item on screen. */
  current: string | undefined;
  onOpen: (id: string) => void;
}) {
  const intl = useIntl();
  const next = nextOf(order, current);
  const go = () => {
    if (next !== undefined) onOpen(next);
  };
  useShortcut({
    id: "tasks.next",
    keys: NEXT_KEY,
    label: intl.formatMessage(messages.next),
    group: intl.formatMessage(messages.group),
    run: go,
  });
  return (
    <>
      <span
        role="status"
        className="max-w-40 min-w-0 shrink wrap-break-word text-xs text-fg-muted"
        data-guide="adjudicate-count"
      >
        {order.length === 0 ? (
          <FormattedMessage {...messages.none} />
        ) : (
          <FormattedMessage {...countMessage} values={{ count: order.length }} />
        )}
      </span>
      {order.length > 0 && (
        <Button
          variant="secondary"
          onPress={go}
          aria-keyshortcuts={NEXT_KEY.toUpperCase()}
          className="h-8 shrink-0 px-3"
          data-guide="adjudicate-next"
        >
          <FormattedMessage {...messages.next} />
          <ArrowRight aria-hidden className="rtl:rotate-180" />
        </Button>
      )}
    </>
  );
}
