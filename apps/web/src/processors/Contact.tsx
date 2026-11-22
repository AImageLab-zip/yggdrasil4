/**
 * Whether anything runs a processor: the time it last reached the server (`lastSeenAt`, stamped
 * by its requests and claims), as "Online", "Last seen 2 hours ago" or "Never connected".
 */
import { Badge } from "@yggdrasil/ui";
import { defineMessage, defineMessages, type IntlShape, useIntl } from "react-intl";
import { formatDateTime } from "../i18n/DateTime.tsx";
import type { Processor } from "./api.ts";
import { isSilent } from "./pipeline.ts";

const messages = defineMessages({
  online: { id: "processors.contact.online", defaultMessage: "Online" },
  never: { id: "processors.contact.never", defaultMessage: "Never connected" },
});

const lastSeenMessage = defineMessage<{ when: string }>({
  id: "processors.contact.lastSeen",
  defaultMessage: "Last seen {when}",
});

/** "5 minutes ago", "3 hours ago", "2 days ago". */
export function ago(intl: IntlShape, at: string, now = Date.now()): string {
  const minutes = Math.max(1, Math.round((now - Date.parse(at)) / 60_000));
  if (minutes < 60) return intl.formatRelativeTime(-minutes, "minute", { numeric: "auto" });
  const hours = Math.round(minutes / 60);
  if (hours < 48) return intl.formatRelativeTime(-hours, "hour", { numeric: "auto" });
  return intl.formatRelativeTime(-Math.round(hours / 24), "day", { numeric: "auto" });
}

/** The contact line of a processor: "Online", or since when nothing was heard of it. */
export function contactText(intl: IntlShape, processor: Processor, now = Date.now()): string {
  if (!isSilent(processor, now)) return intl.formatMessage(messages.online);
  return processor.lastSeenAt
    ? intl.formatMessage(lastSeenMessage, { when: ago(intl, processor.lastSeenAt, now) })
    : intl.formatMessage(messages.never);
}

/** An active registration's contact as a badge: amber once it went silent. */
export function ContactBadge({ processor }: { processor: Processor }) {
  const intl = useIntl();
  if (processor.status !== "active") return null;
  const silent = isSilent(processor);
  return (
    <Badge
      tone={silent ? "warn" : "ok"}
      data-guide="processor-contact"
      {...(processor.lastSeenAt && {
        title: formatDateTime(intl, processor.lastSeenAt),
      })}
    >
      {contactText(intl, processor)}
    </Badge>
  );
}
