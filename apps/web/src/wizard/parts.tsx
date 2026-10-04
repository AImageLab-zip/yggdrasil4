/** Pieces the wizard's steps share: the wizard state, sections, failures and step names. */
import type { ReactNode } from "react";
import { defineMessages, FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import type { Project } from "../projects/data.ts";
import type { DraftProblem } from "./manifest.ts";
import type { StepId } from "./steps.ts";

/** What every step gets from the wizard frame. */
export interface WizardState {
  readonly project: Project;
  /**
   * The manifest draft as exact JSON text. Once there is a version, the published one, with the
   * names and guidelines this app could decrypt in plaintext.
   */
  readonly text: string;
  /** The exact text: the draft, or the published manifest's bytes as the server holds them. */
  readonly exact: string;
  /** Replaces the draft (canonical text from `editManifest`, or an imported file's text). */
  readonly setText: (text: string) => void;
  /** The encrypted-text switch; for a published manifest, whether it encrypts its text. */
  readonly encryptText: boolean;
  readonly setEncryptText: (on: boolean) => void;
  readonly problems: readonly DraftProblem[];
  /** The project has a published manifest: edits after publishing come later (WP-16b). */
  readonly published: boolean;
  /** The admin's declarations are recorded. */
  readonly declared: boolean;
}

export const stepMessages = defineMessages({
  basics: { id: "wizard.step.basics", defaultMessage: "Basics" },
  keys: { id: "wizard.step.keys", defaultMessage: "Declarations and keys" },
  structure: { id: "wizard.step.structure", defaultMessage: "Data structure" },
  modalities: { id: "wizard.step.modalities", defaultMessage: "Modalities" },
  tasks: { id: "wizard.step.tasks", defaultMessage: "Annotation tasks" },
  processors: { id: "wizard.step.processors", defaultMessage: "Processors" },
  members: { id: "wizard.step.members", defaultMessage: "Members" },
  guides: { id: "wizard.step.guides", defaultMessage: "Guides" },
  review: { id: "wizard.step.review", defaultMessage: "Review and publish" },
}) satisfies Record<StepId, MessageDescriptor>;

export function Failure({ error }: { error: unknown }) {
  const intl = useIntl();
  if (!error) return null;
  return (
    <p role="alert" className="text-sm text-error-fg">
      {errorMessage(intl, error)}
    </p>
  );
}

export function Section({
  title,
  guide,
  children,
}: {
  title: string;
  guide: string;
  children: ReactNode;
}) {
  return (
    <section
      className="flex flex-col gap-3 rounded-panel border border-line p-4"
      data-guide={guide}
      aria-label={title}
    >
      <h3 className="text-base font-semibold">{title}</h3>
      {children}
    </section>
  );
}

export function Notice({
  tone = "info",
  guide,
  children,
}: {
  tone?: "info" | "warn" | "ok";
  guide?: string;
  children: ReactNode;
}) {
  const tones = {
    info: "border-line bg-subtle",
    warn: "border-warn/40 bg-warn/10 text-warn-fg",
    ok: "border-ok/40 bg-ok/10 text-ok-fg",
  };
  return (
    <p
      role="status"
      className={`rounded-panel border p-3 text-sm ${tones[tone]}`}
      data-guide={guide}
    >
      {children}
    </p>
  );
}

const readOnlyMessages = defineMessages({
  published: {
    id: "wizard.readOnly",
    defaultMessage: "The manifest is published; changing it after publishing is not available yet.",
  },
});

/** A step's sections, disabled once the manifest is published (edits after it come in WP-16b). */
export function ReadOnly({ wizard, children }: { wizard: WizardState; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-4">
      {wizard.published && (
        <Notice>
          <FormattedMessage {...readOnlyMessages.published} />
        </Notice>
      )}
      <fieldset
        disabled={wizard.published}
        className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
      >
        {children}
      </fieldset>
    </div>
  );
}
