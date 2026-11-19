/**
 * "Next item" (spec §12), in the workspace's top bar, and in annotation mode at the foot of the
 * task panel after the last task: opens the next item of the reader's queue
 * that still needs their input, past the queue item on screen. The answers on screen are saved
 * first; in annotation mode, what leaving the item does (`leave`, explicit submission) runs too.
 */

import { Button, cn } from "@yggdrasil/ui";
import { useShortcut } from "@yggdrasil/viewer-shell";
import { ArrowRight } from "lucide-react";
import { useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { type NextItem, nextItem } from "./api.ts";
import { NEXT_KEY } from "./keys.ts";
import type { AnnotationSession } from "./session.ts";

const messages = defineMessages({
  next: { id: "tasks.next", defaultMessage: "Next item" },
  submitNext: { id: "tasks.submitNext", defaultMessage: "Submit and next" },
  queueEmpty: { id: "tasks.queueEmpty", defaultMessage: "Nothing left in your queue." },
  group: { id: "queue.group", defaultMessage: "Queue" },
});

export interface NextItemButtonProps {
  projectId: string;
  session: AnnotationSession;
  /** The `after` of the queue item on screen, so "Next item" skips it. */
  queueAfter: string | undefined;
  /** Runs before another item opens: leaving the item on screen. */
  leave?: () => void;
  onOpen: (item: NextItem) => void;
  /** The panel's main way on (annotation mode): the primary button. */
  primary?: boolean;
  /** Hidden while another way on comes first (Next task); its key still works. */
  hidden?: boolean;
  /** Leaving the item submits its answers (explicit submission): the button says so. */
  submits?: boolean;
}

export function NextItemButton({
  projectId,
  session,
  queueAfter,
  leave,
  onOpen,
  primary = false,
  hidden = false,
  submits = false,
}: NextItemButtonProps) {
  const intl = useIntl();
  const [queue, setQueue] = useState<{ busy: boolean; empty: boolean; error?: string }>({
    busy: false,
    empty: false,
  });
  const next = async () => {
    setQueue({ busy: true, empty: false });
    try {
      leave?.();
      void session.flush();
      const found = await nextItem(projectId, queueAfter);
      setQueue({ busy: false, empty: found === null });
      if (found) onOpen(found);
    } catch (error) {
      setQueue({ busy: false, empty: false, error: errorMessage(intl, error) });
    }
  };
  useShortcut({
    id: "tasks.next",
    keys: NEXT_KEY,
    label: intl.formatMessage(messages.next),
    group: intl.formatMessage(messages.group),
    run: () => void next(),
  });
  return (
    <>
      {queue.empty && (
        <p
          role="status"
          className={cn(
            "min-w-0 truncate text-xs text-fg-muted",
            primary ? "text-center" : "max-w-40",
          )}
          title={intl.formatMessage(messages.queueEmpty)}
          data-guide="queue-empty"
        >
          <FormattedMessage {...messages.queueEmpty} />
        </p>
      )}
      {queue.error && (
        <p
          role="alert"
          className={cn("min-w-0 truncate text-xs text-error-fg", !primary && "max-w-40")}
          title={queue.error}
        >
          {queue.error}
        </p>
      )}
      <Button
        hidden={hidden}
        variant={primary ? "primary" : "secondary"}
        onPress={() => void next()}
        isDisabled={queue.busy}
        aria-keyshortcuts={NEXT_KEY.toUpperCase()}
        className={primary ? "shrink-0" : "h-8 shrink-0 px-3"}
        data-guide="next-item"
      >
        <FormattedMessage {...(submits ? messages.submitNext : messages.next)} />
        <ArrowRight aria-hidden className="rtl:rotate-180" />
      </Button>
    </>
  );
}
