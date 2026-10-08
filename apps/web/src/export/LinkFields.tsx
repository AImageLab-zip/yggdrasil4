/**
 * An export link and the curl command that downloads it, to copy (owner decision on WP-54c):
 * one part with `-o export.zip` (`-O` would name the file after the secret token) and `-C -` to
 * resume; several parts through the plain-text URL list (`?format=txt`), each saved under its
 * file name. Shared by the exports list and the signed-out link page.
 */
import { Button, TextField } from "@yggdrasil/ui";
import { type ReactNode, useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";

const messages = defineMessages({
  link: { id: "export.link.link", defaultMessage: "Link" },
  curl: { id: "export.link.curl", defaultMessage: "Download with curl" },
  curlHelp: {
    id: "export.link.curlHelp",
    defaultMessage: "Resumable; run it again to continue an interrupted download.",
  },
  curlParts: {
    id: "export.link.curlParts",
    defaultMessage: "Saves every part under its own file name in the current folder.",
  },
  copy: { id: "export.link.copy", defaultMessage: "Copy the link" },
  copyCurl: { id: "export.link.copyCurl", defaultMessage: "Copy the command" },
  copied: { id: "export.link.copied", defaultMessage: "Copied." },
});

/** The curl command line that downloads a link: one part, or every part through the URL list. */
export function curlCommand(link: string, parts: number): string {
  return parts > 1
    ? `curl -L --remote-name-all $(curl -fsS '${link}?format=txt')`
    : `curl -L -C - -o export.zip '${link}'`;
}

function Copy({ text, label, guide }: { text: string; label: ReactNode; guide: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <Button
        onPress={() =>
          void navigator.clipboard?.writeText(text).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
        data-guide={guide}
      >
        {label}
      </Button>
      {copied && (
        <span role="status" className="text-sm text-ok-fg">
          <FormattedMessage {...messages.copied} />
        </span>
      )}
    </div>
  );
}

/** The link and its curl command, each with a Copy button. */
export function LinkFields({ link, parts }: { link: string; parts: number }) {
  const intl = useIntl();
  const command = curlCommand(link, parts);
  return (
    <div className="flex flex-col gap-3">
      <TextField
        label={intl.formatMessage(messages.link)}
        value={link}
        isReadOnly
        data-guide="export-link-value"
      />
      <Copy text={link} label={<FormattedMessage {...messages.copy} />} guide="export-link-copy" />
      <TextField
        label={intl.formatMessage(messages.curl)}
        description={intl.formatMessage(parts > 1 ? messages.curlParts : messages.curlHelp)}
        value={command}
        isReadOnly
        className="font-mono"
        data-guide="export-link-curl"
      />
      <Copy
        text={command}
        label={<FormattedMessage {...messages.copyCurl} />}
        guide="export-link-copy-curl"
      />
    </div>
  );
}
