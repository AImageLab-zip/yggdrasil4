import { cn } from "@yggdrasil/ui";
import type { ReactNode } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { useDocsLink } from "../api/instance.ts";
import { build, sourceLink } from "../build.ts";
import { useLegalLinks } from "./LegalLinks.tsx";

const messages = defineMessages({
  label: { id: "footer.label", defaultMessage: "Site" },
  version: { id: "footer.version", defaultMessage: "Version" },
  docs: { id: "footer.docs", defaultMessage: "Docs" },
  privacy: { id: "footer.privacy", defaultMessage: "Privacy" },
  terms: { id: "footer.terms", defaultMessage: "Terms" },
  source: { id: "footer.source", defaultMessage: "Source code (AGPL)" },
  security: { id: "footer.security", defaultMessage: "Report a security issue" },
  newTab: { id: "footer.newTab", defaultMessage: "(opens in a new tab)" },
});

/** Where security issues are reported privately: the repository's GitHub advisories. */
export function securityReportUrl(sourceUrl: string): string {
  return `${sourceUrl}/security/advisories/new`;
}

function FooterLink({
  href,
  guide,
  children,
}: {
  href: string;
  guide: string;
  children: ReactNode;
}) {
  const intl = useIntl();
  return (
    <li>
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="inline-flex min-h-6 items-center rounded-control underline-offset-2 outline-none hover:text-fg hover:underline focus-visible:focus-ring"
        data-guide={guide}
      >
        {children}
        <span className="sr-only"> {intl.formatMessage(messages.newTab)}</span>
      </a>
    </li>
  );
}

/**
 * The app's slim footer: the version, and links to the docs, the legal texts (when the instance
 * has a site), the source of this exact version (AGPL §13) and private security reporting. The
 * workspace and the viewer's pop-out have none.
 */
export function Footer({ className }: { className?: string }) {
  const intl = useIntl();
  const docs = useDocsLink("");
  const legal = useLegalLinks();
  return (
    <footer
      className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted", className)}
      data-guide="footer"
    >
      <span className="font-mono" translate="no" data-guide="footer-version">
        <span className="sr-only">{intl.formatMessage(messages.version)} </span>
        {build.version}
      </span>
      <nav aria-label={intl.formatMessage(messages.label)}>
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {docs && (
            <FooterLink href={docs} guide="footer-docs">
              <FormattedMessage {...messages.docs} />
            </FooterLink>
          )}
          {legal && (
            <FooterLink href={legal.privacyUrl} guide="footer-privacy">
              <FormattedMessage {...messages.privacy} />
            </FooterLink>
          )}
          {legal && (
            <FooterLink href={legal.termsUrl} guide="footer-terms">
              <FormattedMessage {...messages.terms} />
            </FooterLink>
          )}
          <FooterLink href={sourceLink(build)} guide="footer-source">
            <FormattedMessage {...messages.source} />
          </FooterLink>
          <FooterLink href={securityReportUrl(build.sourceUrl)} guide="footer-security">
            <FormattedMessage {...messages.security} />
          </FooterLink>
        </ul>
      </nav>
    </footer>
  );
}
