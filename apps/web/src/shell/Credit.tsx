/**
 * Who made the software and who runs this installation. "Developed by AImageLab" is the
 * software's credit and appears in every installation's footer, whatever the institution; the
 * institution (`YGG_INSTITUTION_NAME`) is the operator's, and an installation without one names
 * none (never AImageLab in its place).
 */
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { useInstitution } from "../api/instance.ts";

/** AImageLab's page: the credit links the developer, not this installation's landing site. */
export const AIMAGELAB_URL = "https://aimagelab.unimore.it";

const messages = defineMessages({
  developedBy: { id: "credit.developedBy", defaultMessage: "Developed by AImageLab" },
  newTab: { id: "credit.newTab", defaultMessage: "(opens in a new tab)" },
});

/** The footer's credit, linking AImageLab's page in a new tab. */
export function DevelopedBy({ className = "" }: { className?: string }) {
  const intl = useIntl();
  return (
    <a
      href={AIMAGELAB_URL}
      target="_blank"
      rel="noreferrer noopener"
      className={`inline-flex min-h-6 items-center rounded-control text-fg-muted underline-offset-2 outline-none hover:underline focus-visible:focus-ring ${className || "text-sm"}`}
      data-guide="developed-by"
    >
      <FormattedMessage {...messages.developedBy} />
      <span className="sr-only"> {intl.formatMessage(messages.newTab)}</span>
    </a>
  );
}

/** The institution running this installation, when it names one; nothing otherwise. */
export function InstitutionName({ className = "" }: { className?: string }) {
  const institution = useInstitution();
  if (!institution) return null;
  return (
    <span
      className={`min-w-0 wrap-break-word text-fg-muted ${/\btext-(xs|sm|base)\b/.test(className) ? "" : "text-sm"} ${className}`}
      title={institution}
      data-guide="institution"
    >
      {institution}
    </span>
  );
}
