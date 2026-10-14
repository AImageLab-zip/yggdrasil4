/**
 * "Announce a terms change" (WP-107): the notice the terms of use promise, emailed by the
 * platform to every project's admins at least 30 days before the change applies (sooner only
 * when the law requires it). The summary is instance text, never patient data.
 */
import { useMutation } from "@tanstack/react-query";
import { Button, Checkbox, TextArea, TextField } from "@yggdrasil/ui";
import { ScrollText } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Form } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { toasts } from "../toasts.ts";
import { sendTermsNotice } from "./data.ts";
import { ActionDialog, Failure, Footer } from "./ProjectActions.tsx";

const messages = defineMessages({
  button: { id: "admin.terms.button", defaultMessage: "Announce a terms change" },
  title: { id: "admin.terms.title", defaultMessage: "Announce a change to the terms of use" },
  text: {
    id: "admin.terms.text",
    defaultMessage:
      "Emails the admins of every project the day the new terms apply and what changes, as the terms promise: at least 30 days ahead. Publish the new terms on the site first; the email links them.",
  },
  date: { id: "admin.terms.date", defaultMessage: "The new terms apply on" },
  summary: { id: "admin.terms.summary", defaultMessage: "What changes" },
  law: {
    id: "admin.terms.law",
    defaultMessage: "The law requires this change sooner than 30 days",
  },
  send: { id: "admin.terms.send", defaultMessage: "Email every project's admins" },
});

const sent = defineMessage<{ count: number }>({
  id: "admin.terms.sent",
  defaultMessage: "{count, plural, one {# admin} other {# admins}} will get the notice.",
});

export function TermsNotice() {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState("");
  const [summary, setSummary] = useState("");
  const [law, setLaw] = useState(false);
  const send = useMutation({
    mutationFn: () =>
      sendTermsNotice({ effectiveOn: day, summary: summary.trim(), requiredByLaw: law }),
    onSuccess: (count) => {
      toasts.add({ title: intl.formatMessage(sent, { count }), tone: "ok" }, { timeout: 5000 });
      setOpen(false);
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (day && summary.trim()) send.mutate();
  };
  const close = () => setOpen(false);
  return (
    <>
      <Button onPress={() => setOpen(true)} data-guide="console-terms-notice">
        <ScrollText aria-hidden />
        <FormattedMessage {...messages.button} />
      </Button>
      {open && (
        <ActionDialog
          title={intl.formatMessage(messages.title)}
          isOpen
          close={close}
          guide="console-terms-dialog"
        >
          <Form onSubmit={onSubmit} className="flex flex-col gap-3">
            <p className="text-sm text-fg-muted">
              <FormattedMessage {...messages.text} />
            </p>
            <TextField
              type="date"
              label={intl.formatMessage(messages.date)}
              value={day}
              onChange={setDay}
              isRequired
            />
            <TextArea
              label={intl.formatMessage(messages.summary)}
              value={summary}
              onChange={setSummary}
              maxLength={2000}
              isRequired
            />
            <Checkbox isSelected={law} onChange={setLaw}>
              <FormattedMessage {...messages.law} />
            </Checkbox>
            <Failure error={send.error} />
            <Footer close={close}>
              <Button type="submit" variant="primary" isPending={send.isPending}>
                <FormattedMessage {...messages.send} />
              </Button>
            </Footer>
          </Form>
        </ActionDialog>
      )}
    </>
  );
}
