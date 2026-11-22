/** A project request's status and support level, as the console names them. */
import { Badge, type BadgeTone } from "@yggdrasil/ui";
import { defineMessages, FormattedMessage, type MessageDescriptor } from "react-intl";
import type { RequestStatus } from "./data.ts";

export const requestStatusMessages = defineMessages({
  pending: { id: "admin.requests.status.pending", defaultMessage: "Pending" },
  "details-requested": {
    id: "admin.requests.status.detailsRequested",
    defaultMessage: "Details requested",
  },
  approved: { id: "admin.requests.status.approved", defaultMessage: "Approved" },
  declined: { id: "admin.requests.status.declined", defaultMessage: "Declined" },
}) satisfies Record<RequestStatus, MessageDescriptor>;

export const supportMessages = defineMessages({
  hosted: { id: "admin.requests.support.hosted", defaultMessage: "Hosted" },
  "on-prem": { id: "admin.requests.support.onPrem", defaultMessage: "On-prem support" },
});

const statusTones: Record<RequestStatus, BadgeTone> = {
  pending: "info",
  "details-requested": "warn",
  approved: "ok",
  declined: "neutral",
};

export function RequestStatusBadge({ status }: { status: RequestStatus }) {
  return (
    <Badge tone={statusTones[status]} data-guide="request-status">
      <FormattedMessage {...requestStatusMessages[status]} />
    </Badge>
  );
}
