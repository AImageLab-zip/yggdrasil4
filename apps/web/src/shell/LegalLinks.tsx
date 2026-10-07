import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { instanceQuery } from "../api/instance.ts";

const messages = defineMessages({
  label: { id: "legal.label", defaultMessage: "Legal" },
  terms: { id: "legal.terms", defaultMessage: "Terms of use" },
  privacy: { id: "legal.privacy", defaultMessage: "Privacy notice" },
  newTab: { id: "legal.newTab", defaultMessage: "(opens in a new tab)" },
});

/**
 * The instance's terms of use and privacy notice (WP-54): pages of its landing site
 * (`YGG_SITE_URL`), which `GET /v1/instance` names. An instance without a site has neither, and
 * the app shows no links (docs/architecture.md §15).
 */
export function useLegalLinks(): { termsUrl: string; privacyUrl: string } | null {
  const { data } = useQuery(instanceQuery);
  if (!data?.termsUrl || !data.privacyUrl) return null;
  return { termsUrl: data.termsUrl, privacyUrl: data.privacyUrl };
}

/** A link to one of the legal texts, in a new tab so a form being filled in stays as it is. */
export function LegalLink({
  href,
  guide,
  children,
}: {
  href: string;
  guide: "legal-terms" | "legal-privacy";
  children: ReactNode;
}) {
  const intl = useIntl();
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="rounded-control text-fg underline underline-offset-2 outline-none focus-visible:focus-ring"
      data-guide={guide}
    >
      {children}
      <span className="sr-only"> {intl.formatMessage(messages.newTab)}</span>
    </a>
  );
}

/** The footer's links to the terms of use and the privacy notice, when the instance has them. */
export function LegalLinks() {
  const intl = useIntl();
  const links = useLegalLinks();
  if (!links) return null;
  return (
    <nav aria-label={intl.formatMessage(messages.label)} data-guide="legal-links">
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-fg-muted">
        <li>
          <LegalLink href={links.termsUrl} guide="legal-terms">
            <FormattedMessage {...messages.terms} />
          </LegalLink>
        </li>
        <li>
          <LegalLink href={links.privacyUrl} guide="legal-privacy">
            <FormattedMessage {...messages.privacy} />
          </LegalLink>
        </li>
      </ul>
    </nav>
  );
}
