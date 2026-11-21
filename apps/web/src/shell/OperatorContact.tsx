import { useQuery } from "@tanstack/react-query";
import { cn } from "@yggdrasil/ui";
import { defineMessage, useIntl } from "react-intl";
import { instanceQuery } from "../api/instance.ts";

const writeTo = defineMessage<{ email: string }>({
  id: "operatorContact.writeTo",
  defaultMessage: "Operator: {email}",
});

/** The operator's address (`YGG_OPERATOR_EMAIL`), or null when the instance names none. */
export function useOperatorEmail(): string | null {
  const { data } = useQuery(instanceQuery);
  return data?.operatorEmail ?? null;
}

/**
 * "Operator: ops@…" as a mail link, beside a sentence that says to ask the operator; nothing
 * when the instance names no address.
 */
export function OperatorContact({ className }: { className?: string }) {
  const intl = useIntl();
  const email = useOperatorEmail();
  if (!email) return null;
  const [before, after] = intl.formatMessage(writeTo, { email: "\u0000" }).split("\u0000");
  return (
    <p className={cn("text-sm", className)} data-guide="operator-contact">
      {before}
      <a
        href={`mailto:${email}`}
        className="rounded-control break-all underline underline-offset-2 outline-none focus-visible:focus-ring"
      >
        {email}
      </a>
      {after}
    </p>
  );
}
