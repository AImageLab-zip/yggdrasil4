/**
 * The research-use terms every account accepts (spec §9), by version. The API asks for
 * `TERMS_VERSION` (`ygg_api.auth.users.TERMS_VERSION`, which must match: a test compares them)
 * and refuses an acceptance of any other.
 *
 * The wording below is a draft, pending legal review, and says so on screen: it states the points
 * the platform's owner decided (a research platform, not for commercial use; sponsorship welcome;
 * annotation activity recorded for research; not a medical device), not reviewed legal terms. A
 * new wording takes a new version, which asks every account to accept again.
 */
import { defineMessages } from "react-intl";

export const TERMS_VERSION = "2026-10-draft";

export const termsMessages = defineMessages({
  title: { id: "terms.title", defaultMessage: "Research-use terms" },
  draft: {
    id: "terms.draft",
    defaultMessage: "Draft wording, pending legal review.",
  },
  research: {
    id: "terms.research",
    defaultMessage: "This is a research platform. It is not for commercial use.",
  },
  sponsorship: {
    id: "terms.sponsorship",
    defaultMessage: "Companies may support the platform through sponsorship or donations.",
  },
  monitoring: {
    id: "terms.monitoring",
    defaultMessage: "Your activity while you annotate is recorded for research.",
  },
  device: {
    id: "terms.device",
    defaultMessage: "The platform is not a medical device.",
  },
});

/** The points of the terms, in order. */
export const TERMS_POINTS = [
  termsMessages.research,
  termsMessages.sponsorship,
  termsMessages.monitoring,
  termsMessages.device,
] as const;
