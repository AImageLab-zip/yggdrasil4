/**
 * Annotation signatures on screen (YGG1 1.7 §6.5): a member's annotation whose current
 * revision is not signed by who the server says wrote it shows "Author not verified", with why.
 * Consensus, corrections and exports leave it out. A visitor of a demo project, which reads no
 * log, sees what the project publishes as such: "Published by the project", not verified.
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
  excluded: {
    id: "authorship.excluded",
    defaultMessage: "Consensus, corrections and exports leave it out.",
  },
  published: { id: "authorship.published", defaultMessage: "Published by the project" },
  publishedText: {
    id: "authorship.publishedText",
    defaultMessage:
      "The project published this to its visitors. It is shown as the server sends it, not verified against the project's key log, and its author is not named.",
  },
  earlierKey: { id: "authorship.earlierKey", defaultMessage: "Signed with an earlier key" },
  earlierKeyText: {
    id: "authorship.earlierKeyText",
    defaultMessage:
      "Its author signed it with keys they have since replaced or no longer hold (they started over, or left the project). It verifies for the key epoch it was written in.",
  },
});

/**
 * "Author not verified" for a member's annotation whose signature fails; "Signed with an earlier
 * key" for one that verifies under a key the log retired (YGG1 §6.5); nothing otherwise.
 */
export function AuthorBadge({ item }: { item: OpenedAnnotation }) {
  const intl = useIntl();
  const authorship = item.authorship;
  if (authorship?.verified && !authorship.current) {
    return (
      <Badge tone="neutral" data-guide="annotation-author-earlier-key">
        <span title={intl.formatMessage(messages.earlierKeyText)}>
          {intl.formatMessage(messages.earlierKey)}
        </span>
      </Badge>
    );
  }
  if (!authorUnverified(item)) return null;
  return (
    <Badge tone="error" data-guide="annotation-author-unverified">
      {intl.formatMessage(messages.badge)}
    </Badge>
  );
}

/** Why an annotation's author is not verified, and what leaves it out. */
export function AuthorProblem({ item }: { item: OpenedAnnotation }) {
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
      {` ${intl.formatMessage(messages.excluded)}`}
    </p>
  );
}

/**
 * "Published by the project" on what a demo project shows a visitor (spec §9): the server's word,
 * not verified against the log; nothing otherwise.
 */
export function PublishedBadge({ item }: { item: Pick<OpenedAnnotation, "published"> }) {
  const intl = useIntl();
  if (!item.published) return null;
  const text = intl.formatMessage(messages.publishedText);
  return (
    <Badge tone="neutral" data-guide="annotation-published">
      <span title={text}>{intl.formatMessage(messages.published)}</span>
      <span className="sr-only">{text}</span>
    </Badge>
  );
}
