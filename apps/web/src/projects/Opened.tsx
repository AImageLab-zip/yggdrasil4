/**
 * A project's encrypted values on its pages (protocol, notes, secrets, audit reasons): decrypted
 * in the crypto worker, kept in page memory only, and rendered.
 */
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { asText, type EncryptedText, openedQuery, type TextType } from "./data.ts";

const messages = defineMessages({
  decrypting: { id: "project.decrypting", defaultMessage: "Decrypting…" },
  notText: { id: "project.notText", defaultMessage: "The decrypted value is not text." },
});

export function Failure({ error }: { error: unknown }) {
  const intl = useIntl();
  return (
    <p role="alert" className="text-sm text-error-fg">
      {errorMessage(intl, error)}
    </p>
  );
}

/** Decrypts one encrypted value of the project and renders it. */
export function Opened({
  projectId,
  value,
  type,
  render,
}: {
  projectId: string;
  value: EncryptedText;
  type: TextType;
  render: (bytes: Uint8Array) => ReactNode;
}) {
  const opened = useQuery(openedQuery(projectId, value, type));
  if (opened.isError) return <Failure error={opened.error} />;
  if (!opened.data) {
    return (
      <span className="text-sm text-fg-muted">
        <FormattedMessage {...messages.decrypting} />
      </span>
    );
  }
  return render(opened.data);
}

/** Decrypted bytes as text, or a note when they are not. */
export function DecryptedText({ bytes, className }: { bytes: Uint8Array; className?: string }) {
  const text = asText(bytes);
  if (text === null) {
    return (
      <span className="text-sm text-fg-muted">
        <FormattedMessage {...messages.notText} />
      </span>
    );
  }
  return <p className={className ?? "text-sm whitespace-pre-wrap"}>{text}</p>;
}
