/**
 * What the app asks before anything else (spec §9): the account's profile and its acceptance of
 * the research-use terms in force. A new version of the terms asks again, with the profile
 * already filled in. The layout shows it in place of the page, whatever the address, so the page
 * opens once this is done.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox } from "@yggdrasil/ui";
import { type FormEvent, useState } from "react";
import { Form } from "react-aria-components";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { meQuery } from "../auth/session.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { Card } from "./Card.tsx";
import {
  acceptTerms,
  completeProfile,
  draftOf,
  ProfileFields,
  sameProfile,
  sendProfile,
  TermsText,
} from "./profile.tsx";

const messages = defineMessages({
  title: { id: "welcome.title", defaultMessage: "About you" },
  intro: {
    id: "welcome.intro",
    defaultMessage: "Your details and the terms of use.",
  },
  newTerms: {
    id: "welcome.newTerms",
    defaultMessage: "The terms changed. Accept them to continue.",
  },
  profileTitle: { id: "welcome.profileTitle", defaultMessage: "Who you are" },
  accept: { id: "welcome.accept", defaultMessage: "I accept the terms" },
  continue: { id: "welcome.continue", defaultMessage: "Accept and continue" },
});

export function Welcome() {
  usePageGuide(TOURS.welcome);
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const [draft, setDraft] = useState(() => draftOf(me?.profile));
  const [accepted, setAccepted] = useState(false);
  const profile = completeProfile(draft);
  const send = useMutation({
    mutationFn: async () => {
      if (!profile) return;
      if (!sameProfile(profile, me?.profile)) await sendProfile(queryClient, profile);
      await acceptTerms(queryClient);
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (profile && accepted) send.mutate();
  };
  const termsOnly = !!me?.profile;
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4" data-guide="welcome">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
        </h1>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...(termsOnly ? messages.newTerms : messages.intro)} />
        </p>
      </div>
      <Form onSubmit={onSubmit} className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Card title={<FormattedMessage {...messages.profileTitle} />}>
          <ProfileFields draft={draft} onChange={setDraft} />
        </Card>
        <div className="flex min-w-0 flex-col gap-4">
          <TermsText />
          <Checkbox isSelected={accepted} onChange={setAccepted} data-guide="terms-accept">
            {intl.formatMessage(messages.accept)}
          </Checkbox>
          {send.error && (
            <p role="alert" className="text-sm text-error-fg">
              {errorMessage(intl, send.error)}
            </p>
          )}
          <div>
            <Button
              type="submit"
              variant="primary"
              isDisabled={!profile || !accepted}
              isPending={send.isPending}
            >
              <FormattedMessage {...messages.continue} />
            </Button>
          </div>
        </div>
      </Form>
    </div>
  );
}
