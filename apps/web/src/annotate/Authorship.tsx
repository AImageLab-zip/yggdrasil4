/**
 * Annotation signatures on screen (YGG1 1.7 §6.5, WP-100): a member's annotation whose current
 * revision is not signed by who the server says wrote it shows "Author not verified", with why.
 * Review never accepts one and exports leave it out.
 */
import { Badge } from "@yggdrasil/ui";
import { defineMessages, useIntl } from "react-intl";
import { authorUnverified, type OpenedAnnotation } from "./api.ts";

const messages = defineMessages({
  badge: { id: "authorship.badge", defaultMessage: "Author not verified" },
  unsigned: {
    id: "authorship.unsigned",
    defaultMessage: "This revision carries no signature of its author.",
  },
  invalid: {
    id: "authorship.invalid",
    defaultMessage: "This revision's signature does not verify against the project's key log.",
  },
  notTheWriter: {
    id: "authorship.notTheWriter",
    defaultMessage: "This revision is signed by another member than the one shown as its author.",
  },
  noAccept: {
    id: "authorship.noAccept",
    defaultMessage: "It cannot be accepted.",
  },
});

/** "Author not verified" for a member's annotation whose signature fails; nothing otherwise. */
export function AuthorBadge({ item }: { item: OpenedAnnotation }) {
  const intl = useIntl();
  if (!authorUnverified(item)) return null;
  return (
    <Badge tone="error" data-guide="annotation-author-unverified">
      {intl.formatMessage(messages.badge)}
    </Badge>
  );
}

/** Why an annotation's author is not verified, and that review cannot accept it. */
export function AuthorProblem({ item, review }: { item: OpenedAnnotation; review?: boolean }) {
  const intl = useIntl();
  const authorship = item.authorship;
  if (!authorship || authorship.verified) return null;
  const why =
    authorship.reason === "unsigned"
      ? messages.unsigned
      : authorship.reason === "invalid"
        ? messages.invalid
        : messages.notTheWriter;
  return (
    <p className="text-sm text-error-fg" data-guide="annotation-author-problem">
      {intl.formatMessage(why)}
      {review && ` ${intl.formatMessage(messages.noAccept)}`}
    </p>
  );
}
