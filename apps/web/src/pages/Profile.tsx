/**
 * The account's profile and the research-use terms it accepted (spec §9). Changes go to the
 * server a moment after typing stops, and when a field is left: there is nothing to press.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import {
  completeProfile,
  draftOf,
  type Profile,
  type ProfileDraft,
  ProfileFields,
  sameProfile,
  sendProfile,
  TermsText,
} from "../account/profile.tsx";
import { meQuery } from "../auth/session.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";

/** How long typing pauses before a change goes to the server. */
const PAUSE_MS = 800;

const messages = defineMessages({
  title: { id: "profilePage.title", defaultMessage: "Profile" },
  intro: {
    id: "profilePage.intro",
    defaultMessage:
      "Who you are, for the operators of this instance. Changes are kept as you type.",
  },
  incomplete: {
    id: "profilePage.incomplete",
    defaultMessage: "Every field is needed: changes are kept once all are filled in.",
  },
  sending: { id: "profilePage.sending", defaultMessage: "Sending…" },
  upToDate: { id: "profilePage.upToDate", defaultMessage: "Up to date" },
});

const acceptedOn = defineMessage<{ when: string }>({
  id: "profilePage.acceptedOn",
  defaultMessage: "You accepted these terms on {when}.",
});

export function ProfilePage() {
  usePageGuide(TOURS.profile);
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const [draft, setDraft] = useState<ProfileDraft>(() => draftOf(me?.profile));
  const send = useMutation({ mutationFn: (profile: Profile) => sendProfile(queryClient, profile) });
  const profile = completeProfile(draft);
  const changed = !!profile && !sameProfile(profile, me?.profile);
  const latest = useRef<Profile | null>(null);
  latest.current = changed ? profile : null;
  const { mutate } = send;

  const waiting = latest.current ? JSON.stringify(latest.current) : null;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => {
      if (latest.current) mutate(latest.current);
    }, PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, mutate]);

  // Leaving the page sends what is still waiting.
  useEffect(
    () => () => {
      if (latest.current) mutate(latest.current);
    },
    [mutate],
  );

  const flush = () => {
    if (latest.current) mutate(latest.current);
  };

  let state = intl.formatMessage(messages.upToDate);
  if (!profile) state = intl.formatMessage(messages.incomplete);
  else if (send.isPending || (changed && !send.isError)) {
    state = intl.formatMessage(messages.sending);
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
        </h1>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: blur bubbles from the fields. */}
      <div onBlur={flush}>
        <ProfileFields draft={draft} onChange={setDraft} />
      </div>
      <p role="status" className="text-sm text-fg-muted" data-guide="profile-state">
        {state}
      </p>
      {send.error && !send.isPending && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, send.error)}
        </p>
      )}
      <TermsText />
      {me?.termsAcceptedAt && (
        <p className="text-sm text-fg-muted" data-guide="terms-accepted">
          {intl.formatMessage(acceptedOn, {
            when: intl.formatDate(me.termsAcceptedAt, { dateStyle: "long", timeStyle: "short" }),
          })}
        </p>
      )}
    </div>
  );
}
