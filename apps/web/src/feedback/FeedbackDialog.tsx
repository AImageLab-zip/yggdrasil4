import { useMutation, useQuery } from "@tanstack/react-query";
import { useParams, useRouterState } from "@tanstack/react-router";
import { Button, Dialog, Modal, TextArea, ToggleButton, ToggleButtonGroup } from "@yggdrasil/ui";
import { useMemo } from "react";
import { defineMessages, FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";
import { meQuery } from "../auth/session.ts";
import { build } from "../build.ts";
import { errorMessage } from "../errors.ts";
import { projectQuery } from "../projects/data.ts";
import { toasts } from "../toasts.ts";
import { type FeedbackContext, type FeedbackKind, feedbackContext } from "./context.ts";
import { sendFeedback } from "./data.ts";

const messages = defineMessages({
  title: { id: "feedback.title", defaultMessage: "Suggest a change" },
  kind: { id: "feedback.kind", defaultMessage: "Kind" },
  text: { id: "feedback.text", defaultMessage: "What should change?" },
  plaintext: {
    id: "feedback.plaintext",
    defaultMessage: "Not encrypted. No patient data.",
  },
  whatIsSent: { id: "feedback.whatIsSent", defaultMessage: "What is sent" },
  page: { id: "feedback.context.page", defaultMessage: "Page" },
  pageTitle: { id: "feedback.context.title", defaultMessage: "Title" },
  project: { id: "feedback.context.project", defaultMessage: "Project" },
  version: { id: "feedback.context.version", defaultMessage: "Version" },
  locale: { id: "feedback.context.locale", defaultMessage: "Language" },
  browser: { id: "feedback.context.browser", defaultMessage: "Browser" },
  viewport: { id: "feedback.context.viewport", defaultMessage: "Window" },
  you: { id: "feedback.context.you", defaultMessage: "You" },
  cancel: { id: "feedback.cancel", defaultMessage: "Cancel" },
  send: { id: "feedback.send", defaultMessage: "Send" },
  sending: { id: "feedback.sending", defaultMessage: "Sending…" },
  sent: { id: "feedback.sent", defaultMessage: "Thanks, sent" },
});

export const feedbackKindMessages = defineMessages({
  idea: { id: "feedback.kind.idea", defaultMessage: "Idea" },
  problem: { id: "feedback.kind.problem", defaultMessage: "Problem" },
  question: { id: "feedback.kind.question", defaultMessage: "Question" },
}) satisfies Record<FeedbackKind, MessageDescriptor>;

export const FEEDBACK_KINDS: readonly FeedbackKind[] = ["idea", "problem", "question"];

/** The longest text the server takes. */
const MAX_TEXT = 4000;

/** What the page on screen attaches: route, path without query, title, project, browser. */
function usePageContext(): FeedbackContext {
  const intl = useIntl();
  const match = useRouterState({ select: (state) => state.matches.at(-1) });
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const { projectId } = useParams({ strict: false });
  // Not in the console, whose project pages are not the member's (the members' API: 404).
  const inConsole = /^\/admin(\/|$)/.test(pathname);
  const project = useQuery({
    ...projectQuery(projectId ?? ""),
    enabled: !!projectId && !inConsole,
  });
  const route = match?.fullPath ?? "";
  const projectFacts = projectId && project.data;
  return useMemo(
    () =>
      feedbackContext({
        route,
        path: pathname,
        title: document.title,
        version: build.version,
        commit: build.commit,
        locale: intl.locale,
        userAgent: navigator.userAgent,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        project: projectFacts ? { slug: projectFacts.slug, title: projectFacts.title } : undefined,
      }),
    [route, pathname, intl.locale, projectFacts],
  );
}

/** One "name: value" line of "What is sent". */
function Fact({ label, value }: { label: MessageDescriptor; value: string }) {
  return (
    <>
      <dt className="text-fg-muted">
        <FormattedMessage {...label} />
      </dt>
      <dd className="min-w-0 wrap-break-word" title={value}>
        {value}
      </dd>
    </>
  );
}

export interface FeedbackDraft {
  kind: FeedbackKind;
  text: string;
}

/**
 * "Suggest a change": an idea, a problem or a question to the instance's superadmins, with where
 * it was sent from (shown under "What is sent"). The draft lives in the Help menu, so closing the
 * dialog keeps it until it is sent.
 */
export function FeedbackDialog({
  isOpen,
  onOpenChange,
  draft,
  onDraft,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  draft: FeedbackDraft;
  onDraft: (draft: FeedbackDraft) => void;
}) {
  const intl = useIntl();
  const { data: me } = useQuery(meQuery);
  const context = usePageContext();
  const send = useMutation({
    mutationFn: () => sendFeedback(draft.kind, draft.text.trim(), context),
    onSuccess: () => {
      toasts.add({ title: intl.formatMessage(messages.sent), tone: "ok" }, { timeout: 5000 });
      onDraft({ kind: "idea", text: "" });
      onOpenChange(false);
    },
  });
  const name = [me?.profile?.givenName, me?.profile?.familyName].filter(Boolean).join(" ");
  const sender = [name, me?.email].filter(Boolean).join(" · ");
  const empty = !draft.text.trim();

  return (
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} isDismissable className="max-w-lg">
      <Dialog title={intl.formatMessage(messages.title)} data-guide="feedback-dialog">
        {({ close }) => (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!empty && !send.isPending) send.mutate();
            }}
          >
            <ToggleButtonGroup
              label={intl.formatMessage(messages.kind)}
              selectionMode="single"
              disallowEmptySelection
              selectedKeys={[draft.kind]}
              onSelectionChange={(keys) => {
                const [kind] = [...keys];
                if (kind) onDraft({ ...draft, kind: kind as FeedbackKind });
              }}
              data-guide="feedback-kind"
            >
              {FEEDBACK_KINDS.map((kind) => (
                <ToggleButton key={kind} id={kind}>
                  <FormattedMessage {...feedbackKindMessages[kind]} />
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
            <TextArea
              label={intl.formatMessage(messages.text)}
              description={intl.formatMessage(messages.plaintext)}
              value={draft.text}
              onChange={(text) => onDraft({ ...draft, text })}
              isRequired
              maxLength={MAX_TEXT}
              rows={6}
              autoFocus
              data-guide="feedback-text"
            />
            <details className="text-xs" data-guide="feedback-context">
              <summary className="cursor-pointer rounded-control text-fg-muted outline-none select-none hover:text-fg focus-visible:focus-ring">
                <FormattedMessage {...messages.whatIsSent} />
              </summary>
              <dl className="mt-2 grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1">
                <Fact label={messages.page} value={context.path} />
                {context.title && <Fact label={messages.pageTitle} value={context.title} />}
                {context.project && (
                  <Fact
                    label={messages.project}
                    value={`${context.project.title} (${context.project.slug})`}
                  />
                )}
                <Fact
                  label={messages.version}
                  value={[
                    context.version,
                    /^[0-9a-f]{40}$/.test(context.commit) ? context.commit.slice(0, 12) : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                />
                <Fact label={messages.locale} value={context.locale} />
                <Fact label={messages.browser} value={context.browser} />
                {context.viewport && (
                  <Fact
                    label={messages.viewport}
                    value={`${context.viewport.width}×${context.viewport.height}`}
                  />
                )}
                {sender && <Fact label={messages.you} value={sender} />}
              </dl>
            </details>
            {send.isError && (
              <p role="alert" className="text-sm text-error-fg">
                {errorMessage(intl, send.error)}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onPress={close}>
                <FormattedMessage {...messages.cancel} />
              </Button>
              <Button
                type="submit"
                variant="primary"
                isDisabled={empty || send.isPending}
                data-guide="feedback-send"
              >
                <FormattedMessage {...(send.isPending ? messages.sending : messages.send)} />
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </Modal>
  );
}
