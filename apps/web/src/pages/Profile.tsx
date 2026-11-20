/**
 * The account's profile, its language and theme, and the research-use terms it accepted (spec
 * §9). Profile changes go to the server a moment after typing stops, and when a field is left:
 * there is nothing to press.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ToggleButton, ToggleButtonGroup } from "@yggdrasil/ui";
import { useEffect, useRef } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { Card } from "../account/Card.tsx";
import { forgetProfileDraft, useProfileDraft } from "../account/draft.ts";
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
import { LOCALE_NAMES, LOCALES, useLocale } from "../i18n/index.ts";
import { useChooseLocale } from "../i18n/LocaleSwitch.tsx";
import { themeNames } from "../shell/AccountMenu.tsx";
import { chooseTheme, THEMES, useTheme } from "../theme.ts";

/** How long typing pauses before a change goes to the server. */
const PAUSE_MS = 800;

const messages = defineMessages({
  title: { id: "profilePage.title", defaultMessage: "Profile" },
  incomplete: {
    id: "profilePage.incomplete",
    defaultMessage: "All fields required.",
  },
  sending: { id: "profilePage.sending", defaultMessage: "Sending…" },
  preferences: { id: "profilePage.preferences", defaultMessage: "Preferences" },
  language: { id: "profilePage.language", defaultMessage: "Language" },
  theme: { id: "profilePage.theme", defaultMessage: "Theme" },
  upToDate: { id: "profilePage.upToDate", defaultMessage: "Up to date" },
});

const acceptedOn = defineMessage<{ when: string }>({
  id: "profilePage.acceptedOn",
  defaultMessage: "Accepted {when}.",
});

export function ProfilePage() {
  usePageGuide(TOURS.profile);
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  // An incomplete edit is kept in this tab (not sent), so leaving and coming back keeps it.
  const [draft, setDraft] = useProfileDraft(me?.id ?? "", () => draftOf(me?.profile));
  const send = useMutation({
    mutationFn: (profile: Profile) => sendProfile(queryClient, profile),
    onSuccess: (sent) => {
      if (sameProfile(sent, completeProfile(latestDraft.current))) forgetProfileDraft();
    },
  });
  const latestDraft = useRef<ProfileDraft>(draft);
  latestDraft.current = draft;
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

  // A complete draft the server already has needs keeping no more.
  const settled = !!profile && !changed;
  useEffect(() => {
    if (settled) forgetProfileDraft();
  }, [settled]);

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
    <div className="grid min-h-0 gap-4 lg:grid-cols-2 lg:items-start">
      <Card title={<FormattedMessage {...messages.title} />} guide="profile-card">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: blur bubbles from the fields. */}
        <div onBlur={flush}>
          <ProfileFields draft={draft} onChange={setDraft} showErrors={!profile} />
        </div>
        <p role="status" className="text-xs text-fg-muted" data-guide="profile-state">
          {state}
        </p>
        {send.error && !send.isPending && (
          <p role="alert" className="text-sm text-error-fg">
            {errorMessage(intl, send.error)}
          </p>
        )}
      </Card>
      <div className="flex min-w-0 flex-col gap-4">
        <Preferences />
        <TermsText>
          {me?.termsAcceptedAt && (
            <span data-guide="terms-accepted">
              {intl.formatMessage(acceptedOn, {
                when: intl.formatDate(me.termsAcceptedAt, {
                  dateStyle: "long",
                  timeStyle: "short",
                }),
              })}
            </span>
          )}
        </TermsText>
      </div>
    </div>
  );
}

/** The interface language and the theme: the account menu's quick switches, at rest here. */
function Preferences() {
  const intl = useIntl();
  const locale = useLocale();
  const chooseLocale = useChooseLocale();
  const theme = useTheme();
  return (
    <Card title={<FormattedMessage {...messages.preferences} />} guide="profile-preferences">
      <div className="flex flex-wrap gap-x-8 gap-y-3">
        <ToggleButtonGroup
          label={intl.formatMessage(messages.language)}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[locale]}
          onSelectionChange={(keys) => {
            const [key] = [...keys];
            const next = LOCALES.find((id) => id === key);
            if (next) chooseLocale(next);
          }}
          data-guide="profile-language"
        >
          {LOCALES.map((id) => (
            <ToggleButton key={id} id={id} lang={id}>
              {LOCALE_NAMES[id]}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        <ToggleButtonGroup
          label={intl.formatMessage(messages.theme)}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[theme]}
          onSelectionChange={(keys) => {
            const [key] = [...keys];
            const next = THEMES.find((id) => id === key);
            if (next) chooseTheme(next);
          }}
          data-guide="profile-theme"
        >
          {THEMES.map((id) => (
            <ToggleButton key={id} id={id}>
              <FormattedMessage {...themeNames[id]} />
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </div>
    </Card>
  );
}
