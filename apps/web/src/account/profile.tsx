/**
 * The account's profile (given and family name, affiliation type, institution) and the
 * research-use terms (spec §4, §9): plaintext account data, sent as they are.
 */
import type { QueryClient } from "@tanstack/react-query";
import { Radio, RadioGroup, TextField } from "@yggdrasil/ui";
import { CircleAlert } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { meQuery } from "../auth/session.ts";
import { LegalLink, useLegalLinks } from "../shell/LegalLinks.tsx";
import { TERMS_POINTS, TERMS_VERSION, termsMessages } from "./terms.ts";

export type Profile = Schemas["AccountProfile"];
export type Affiliation = Schemas["Affiliation"];

export const AFFILIATIONS: readonly Affiliation[] = ["research", "company", "student", "clinical"];

const messages = defineMessages({
  givenName: { id: "profile.givenName", defaultMessage: "Given name" },
  familyName: { id: "profile.familyName", defaultMessage: "Family name" },
  affiliation: { id: "profile.affiliation", defaultMessage: "Affiliation" },
  institution: { id: "profile.institution", defaultMessage: "Institution" },
  institutionHelp: {
    id: "profile.institutionHelp",
    defaultMessage: "The university, hospital, institute or company.",
  },
  fullTerms: { id: "profile.fullTerms", defaultMessage: "The full terms of use" },
});

export const affiliationNames = defineMessages({
  research: { id: "profile.affiliation.research", defaultMessage: "Research institution" },
  company: { id: "profile.affiliation.company", defaultMessage: "Company" },
  student: { id: "profile.affiliation.student", defaultMessage: "Student" },
  clinical: { id: "profile.affiliation.clinical", defaultMessage: "Clinical" },
});

const versionMessage = defineMessage<{ version: string }>({
  id: "terms.version",
  defaultMessage: "Version {version}",
});

/** The profile as the form edits it: every field text, the affiliation null until chosen. */
export interface ProfileDraft {
  givenName: string;
  familyName: string;
  affiliation: Affiliation | null;
  institution: string;
}

export function draftOf(profile: Profile | null | undefined): ProfileDraft {
  return {
    givenName: profile?.givenName ?? "",
    familyName: profile?.familyName ?? "",
    affiliation: profile?.affiliation ?? null,
    institution: profile?.institution ?? "",
  };
}

/** The draft as the API takes it, or null while a field is missing or too long. */
export function completeProfile(draft: ProfileDraft): Profile | null {
  const givenName = draft.givenName.trim();
  const familyName = draft.familyName.trim();
  const institution = draft.institution.trim();
  if (!givenName || !familyName || !institution || !draft.affiliation) return null;
  if (givenName.length > 100 || familyName.length > 100 || institution.length > 200) return null;
  return { givenName, familyName, affiliation: draft.affiliation, institution };
}

/** Whether two profiles say the same. */
export function sameProfile(a: Profile | null | undefined, b: Profile | null | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    a.givenName === b.givenName &&
    a.familyName === b.familyName &&
    a.affiliation === b.affiliation &&
    a.institution === b.institution
  );
}

export async function sendProfile(queryClient: QueryClient, profile: Profile): Promise<Profile> {
  const sent = unwrap(await api.PUT("/v1/me/profile", { body: profile }));
  queryClient.setQueryData(meQuery.queryKey, (me) => (me ? { ...me, profile: sent } : me));
  return sent;
}

export async function acceptTerms(queryClient: QueryClient): Promise<void> {
  const accepted = unwrap(await api.POST("/v1/me/terms", { body: { version: TERMS_VERSION } }));
  queryClient.setQueryData(meQuery.queryKey, (me) =>
    me ? { ...me, termsAcceptedAt: accepted.acceptedAt } : me,
  );
}

/** The profile's fields. */
export function ProfileFields({
  draft,
  onChange,
}: {
  draft: ProfileDraft;
  onChange: (draft: ProfileDraft) => void;
}) {
  const intl = useIntl();
  const set =
    <K extends keyof ProfileDraft>(key: K) =>
    (value: ProfileDraft[K]) =>
      onChange({ ...draft, [key]: value });
  return (
    <div className="flex flex-col gap-3" data-guide="profile-fields">
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label={intl.formatMessage(messages.givenName)}
          value={draft.givenName}
          onChange={set("givenName")}
          autoComplete="given-name"
          maxLength={100}
          isRequired
        />
        <TextField
          label={intl.formatMessage(messages.familyName)}
          value={draft.familyName}
          onChange={set("familyName")}
          autoComplete="family-name"
          maxLength={100}
          isRequired
        />
      </div>
      <RadioGroup
        label={intl.formatMessage(messages.affiliation)}
        value={draft.affiliation}
        onChange={(value) => set("affiliation")(value as Affiliation)}
        isRequired
        data-guide="profile-affiliation"
      >
        {AFFILIATIONS.map((id) => (
          <Radio key={id} value={id}>
            <FormattedMessage {...affiliationNames[id]} />
          </Radio>
        ))}
      </RadioGroup>
      <TextField
        label={intl.formatMessage(messages.institution)}
        description={intl.formatMessage(messages.institutionHelp)}
        value={draft.institution}
        onChange={set("institution")}
        autoComplete="organization"
        maxLength={200}
        isRequired
      />
    </div>
  );
}

/** The research-use terms in force, with their version and a link to the full terms of use. */
export function TermsText({ headingLevel = 2 }: { headingLevel?: 2 | 3 }) {
  const intl = useIntl();
  const legal = useLegalLinks();
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <section
      className="flex flex-col gap-2 rounded-panel border border-line bg-surface p-4"
      aria-labelledby="terms-title"
      data-guide="terms-text"
      data-version={TERMS_VERSION}
    >
      <Heading id="terms-title" className="text-base font-semibold">
        <FormattedMessage {...termsMessages.title} />
      </Heading>
      <p className="flex items-center gap-1.5 text-sm font-medium text-warn-fg">
        <CircleAlert aria-hidden className="size-4 shrink-0" />
        <FormattedMessage {...termsMessages.draft} />
      </p>
      <ul className="list-disc ps-5 text-sm">
        {TERMS_POINTS.map((point) => (
          <li key={point.id}>
            <FormattedMessage {...point} />
          </li>
        ))}
      </ul>
      <p className="flex flex-wrap gap-x-3 text-xs text-fg-muted">
        <span>{intl.formatMessage(versionMessage, { version: TERMS_VERSION })}</span>
        {legal && (
          <LegalLink href={legal.termsUrl} guide="legal-terms">
            <FormattedMessage {...messages.fullTerms} />
          </LegalLink>
        )}
      </p>
    </section>
  );
}
