import { ShieldAlert } from "lucide-react";
import { defineMessages, FormattedMessage, type MessageDescriptor } from "react-intl";
import type { LogAlert } from "../crypto/service.ts";
import type { ProjectKeys } from "./data.ts";

const messages = defineMessages({
  awaitingWrap: {
    id: "project.awaitingWrap",
    defaultMessage:
      "Your key for this project has not been shared yet. A project admin's app shares it the next time an admin opens the project.",
  },
  alertAdvice: {
    id: "project.alertAdvice",
    defaultMessage:
      "Key operations for this project are blocked in this browser. Tell a project admin, and compare safety codes with them before trusting the project again.",
  },
});

export const alertMessages = defineMessages({
  "root-changed": {
    id: "project.alert.rootChanged",
    defaultMessage:
      "The server now shows this project with a different origin than the one this browser pinned.",
  },
  fork: {
    id: "project.alert.fork",
    defaultMessage: "The server rewrote part of this project's signed history.",
  },
  rollback: {
    id: "project.alert.rollback",
    defaultMessage:
      "The server's copy of this project's signed history ends before what this browser verified.",
  },
  invalid: {
    id: "project.alert.invalid",
    defaultMessage:
      "New records in this project's signed history have bad signatures or break its rules.",
  },
  unreadable: {
    id: "project.alert.unreadable",
    defaultMessage:
      "This browser's record of what it verified for this project cannot be read: it is damaged or was replaced.",
  },
}) satisfies Record<LogAlert, MessageDescriptor>;

/** A log alert, or the wait for the project key. */
export function KeyNotice({ keys }: { keys: ProjectKeys | undefined }) {
  if (!keys?.log) return null;
  if (keys.log.alert) {
    return (
      <div
        role="alert"
        className="flex gap-2 rounded-panel border border-error/40 bg-error/10 p-3 text-sm text-error-fg"
        data-guide="log-alert"
      >
        <ShieldAlert aria-hidden className="size-5 shrink-0" />
        <div className="flex flex-col gap-1">
          <p className="font-medium">
            <FormattedMessage {...alertMessages[keys.log.alert]} />
          </p>
          <p>
            <FormattedMessage {...messages.alertAdvice} />
          </p>
        </div>
      </div>
    );
  }
  if (keys.log.epoch > 0 && keys.epochs.length === 0) {
    return (
      <p
        role="status"
        className="rounded-panel border border-warn/40 bg-warn/10 p-3 text-sm text-warn-fg"
        data-guide="awaiting-wrap"
      >
        <FormattedMessage {...messages.awaitingWrap} />
      </p>
    );
  }
  return null;
}
