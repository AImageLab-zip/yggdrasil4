/**
 * One project request (spec §13 requests inbox): what the requester wrote, and approve, ask for
 * details or decline. Approval creates the shell with the requester as its first admin; asking
 * and declining email the requester, who answers by replying to the email.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Button, NumberField, TextArea, TextField } from "@yggdrasil/ui";
import { Check, MessageSquare, X } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { Form } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { toasts } from "../toasts.ts";
import { ConsolePage, Panel } from "./ConsolePage.tsx";
import {
  actorQuery,
  adminRequestQuery,
  approveRequest,
  askForDetails,
  declineRequest,
  isOpen,
  type ProjectRequest,
  SLUG_PATTERN,
  slugify,
} from "./data.ts";
import { formatWhen, GIB } from "./format.ts";
import { ActionDialog, Failure, Footer } from "./ProjectActions.tsx";
import { RequestSummary } from "./RequestSummary.tsx";
import { RequestStatusBadge, supportMessages } from "./requestStatus.tsx";

const route = getRouteApi("/app/admin/requests/$requestId");

const messages = defineMessages({
  back: { id: "admin.request.back", defaultMessage: "Requests" },
  loading: { id: "admin.request.loading", defaultMessage: "Loading the request…" },
  notFound: { id: "admin.request.notFound", defaultMessage: "No such request." },
  requester: { id: "admin.request.requester", defaultMessage: "Requester" },
  institution: { id: "admin.request.institution", defaultMessage: "Institution" },
  email: { id: "admin.request.email", defaultMessage: "Email (verified)" },
  summary: { id: "admin.request.summary", defaultMessage: "Summary" },
  modalities: { id: "admin.request.modalities", defaultMessage: "Modalities" },
  formsOnly: { id: "admin.request.formsOnly", defaultMessage: "None: clinical forms only" },
  dataVolume: { id: "admin.request.dataVolume", defaultMessage: "Data volume" },
  annotators: { id: "admin.request.annotators", defaultMessage: "Annotators" },
  ethics: { id: "admin.request.ethics", defaultMessage: "Ethics approval" },
  duration: { id: "admin.request.duration", defaultMessage: "Duration" },
  support: { id: "admin.request.support", defaultMessage: "Support" },
  received: { id: "admin.request.received", defaultMessage: "Received" },
  handled: { id: "admin.request.handled", defaultMessage: "Last handled" },
  reply: { id: "admin.request.reply", defaultMessage: "Last message emailed" },
  project: { id: "admin.request.project", defaultMessage: "Project" },
  openProject: { id: "admin.request.openProject", defaultMessage: "Open in the console" },
  projectDeleted: { id: "admin.request.projectDeleted", defaultMessage: "Deleted" },
  details: { id: "admin.request.details", defaultMessage: "What they need" },
  ethicsApproved: { id: "admin.request.ethics.approved", defaultMessage: "Approved" },
  ethicsPending: { id: "admin.request.ethics.pending", defaultMessage: "Under review" },
  ethicsNotRequired: { id: "admin.request.ethics.notRequired", defaultMessage: "Not required" },
  // Actions.
  approve: { id: "admin.request.approve", defaultMessage: "Approve" },
  approveTitle: { id: "admin.request.approveTitle", defaultMessage: "Approve this request?" },
  approveText: {
    id: "admin.request.approveText",
    defaultMessage: "Creates an empty project and invites the requester as its admin.",
  },
  slug: { id: "admin.request.slug", defaultMessage: "Slug" },
  slugHelp: {
    id: "admin.request.slugHelp",
    defaultMessage: "a–z, 0–9, inner hyphens; max 63",
  },
  slugInvalid: {
    id: "admin.request.slugInvalid",
    defaultMessage: "Lowercase letters, digits and inner hyphens only.",
  },
  title: { id: "admin.request.title", defaultMessage: "Project title" },
  publicSummary: { id: "admin.request.publicSummary", defaultMessage: "Public summary" },
  publicSummaryHelp: {
    id: "admin.request.publicSummaryHelp",
    defaultMessage: "Optional. Visible to members.",
  },
  storage: { id: "admin.request.storage", defaultMessage: "Storage quota" },
  members: { id: "admin.request.members", defaultMessage: "Member quota" },
  processors: { id: "admin.request.processors", defaultMessage: "Processor quota" },
  approveConfirm: { id: "admin.request.approveConfirm", defaultMessage: "Approve and invite" },
  approved: {
    id: "admin.request.approved",
    defaultMessage: "Approved. Requester invited as admin.",
  },
  ask: { id: "admin.request.ask", defaultMessage: "Ask for details" },
  askShort: { id: "admin.request.askShort", defaultMessage: "Ask" },
  askTitle: { id: "admin.request.askTitle", defaultMessage: "Ask for details" },
  askText: {
    id: "admin.request.askText",
    defaultMessage: "Emailed to the requester. The request stays open.",
  },
  message: { id: "admin.request.message", defaultMessage: "Message" },
  askConfirm: { id: "admin.request.askConfirm", defaultMessage: "Send message" },
  asked: { id: "admin.request.asked", defaultMessage: "Message sent." },
  decline: { id: "admin.request.decline", defaultMessage: "Decline" },
  declineTitle: { id: "admin.request.declineTitle", defaultMessage: "Decline this request?" },
  declineText: {
    id: "admin.request.declineText",
    defaultMessage: "The requester is emailed. Cannot be reopened.",
  },
  declineMessage: { id: "admin.request.declineMessage", defaultMessage: "Message (optional)" },
  declineConfirm: { id: "admin.request.declineConfirm", defaultMessage: "Decline request" },
  declined: { id: "admin.request.declined", defaultMessage: "Request declined." },
});

const fromMessage = defineMessage<{ name: string; institution: string; when: string }>({
  id: "admin.request.from",
  defaultMessage: "From {name}, {institution}, received {when}",
});

const handledBy = defineMessage<{ when: string; who: string }>({
  id: "admin.request.handledBy",
  defaultMessage: "{when} by {who}",
});

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-4">
      <dt className="shrink-0 text-sm text-fg-muted sm:w-36">{label}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
    </div>
  );
}

export function ApproveDialog({ request, close }: { request: ProjectRequest; close: () => void }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [slug, setSlug] = useState(() => slugify(request.projectTitle));
  const [title, setTitle] = useState(request.projectTitle);
  const [summary, setSummary] = useState("");
  const [storage, setStorage] = useState(100);
  const [members, setMembers] = useState(50);
  const [processors, setProcessors] = useState(5);
  const approve = useMutation({
    mutationFn: () =>
      approveRequest(queryClient, request.id, {
        slug,
        title: title.trim() || request.projectTitle,
        summary: summary.trim(),
        quotas: { storageBytes: Math.round(storage * GIB), members, processors },
      }),
    onSuccess: () => {
      toasts.add({ title: intl.formatMessage(messages.approved), tone: "ok" }, { timeout: 5000 });
      close();
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (SLUG_PATTERN.test(slug)) approve.mutate();
  };
  return (
    <ActionDialog
      title={intl.formatMessage(messages.approveTitle)}
      isOpen
      close={close}
      guide="console-approve-dialog"
      className="max-h-[90dvh] overflow-y-auto"
    >
      <Form onSubmit={onSubmit} className="flex flex-col gap-3">
        <p className="text-sm">
          <FormattedMessage {...messages.approveText} />
        </p>
        <TextField
          label={intl.formatMessage(messages.slug)}
          description={intl.formatMessage(messages.slugHelp)}
          value={slug}
          onChange={setSlug}
          isRequired
          maxLength={63}
          mono
          autoComplete="off"
          validate={(value) =>
            value && !SLUG_PATTERN.test(value) ? intl.formatMessage(messages.slugInvalid) : null
          }
          data-guide="console-approve-slug"
        />
        <TextField
          label={intl.formatMessage(messages.title)}
          value={title}
          onChange={setTitle}
          isRequired
          maxLength={200}
        />
        <TextArea
          label={intl.formatMessage(messages.publicSummary)}
          description={intl.formatMessage(messages.publicSummaryHelp)}
          value={summary}
          onChange={setSummary}
          maxLength={2000}
        />
        <NumberField
          label={intl.formatMessage(messages.storage)}
          unit="GiB"
          value={storage}
          onChange={setStorage}
          minValue={0}
          step={0.1}
          formatOptions={{ maximumFractionDigits: 3 }}
          isRequired
        />
        <NumberField
          label={intl.formatMessage(messages.members)}
          value={members}
          onChange={setMembers}
          minValue={1}
          step={1}
          isRequired
        />
        <NumberField
          label={intl.formatMessage(messages.processors)}
          value={processors}
          onChange={setProcessors}
          minValue={0}
          step={1}
          isRequired
        />
        <Failure error={approve.error} />
        <Footer close={close}>
          <Button type="submit" variant="primary" isPending={approve.isPending}>
            <Check aria-hidden />
            <FormattedMessage {...messages.approveConfirm} />
          </Button>
        </Footer>
      </Form>
    </ActionDialog>
  );
}

export function MessageDialog({
  request,
  kind,
  close,
}: {
  request: ProjectRequest;
  kind: "ask" | "decline";
  close: () => void;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState("");
  const ask = kind === "ask";
  const send = useMutation({
    mutationFn: () =>
      ask
        ? askForDetails(queryClient, request.id, message.trim())
        : declineRequest(queryClient, request.id, message.trim()),
    onSuccess: () => {
      toasts.add(
        { title: intl.formatMessage(ask ? messages.asked : messages.declined), tone: "ok" },
        { timeout: 5000 },
      );
      close();
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!ask || message.trim()) send.mutate();
  };
  return (
    <ActionDialog
      title={intl.formatMessage(ask ? messages.askTitle : messages.declineTitle)}
      isOpen
      close={close}
      guide={ask ? "console-ask-dialog" : "console-decline-dialog"}
      alert={!ask}
    >
      <Form onSubmit={onSubmit} className="flex flex-col gap-3">
        <p className="text-sm">
          <FormattedMessage {...(ask ? messages.askText : messages.declineText)} />
        </p>
        <TextArea
          label={intl.formatMessage(ask ? messages.message : messages.declineMessage)}
          value={message}
          onChange={setMessage}
          isRequired={ask}
          maxLength={5000}
          rows={5}
          autoFocus
        />
        <Failure error={send.error} />
        <Footer close={close}>
          <Button
            type="submit"
            variant={ask ? "primary" : "danger"}
            isDisabled={ask && !message.trim()}
            isPending={send.isPending}
          >
            <FormattedMessage {...(ask ? messages.askConfirm : messages.declineConfirm)} />
          </Button>
        </Footer>
      </Form>
    </ActionDialog>
  );
}

/**
 * Approve, ask for details or decline. `compact` (a table row): the buttons name the request for
 * screen readers, and Ask and Decline are quieter.
 */
export function RequestActions({
  request,
  compact = false,
}: {
  request: ProjectRequest;
  compact?: boolean;
}) {
  const [open, setOpen] = useState<"approve" | "ask" | "decline" | null>(null);
  const close = () => setOpen(null);
  const which = compact ? <span className="sr-only">: {request.projectTitle}</span> : null;
  return (
    <div
      className={compact ? "flex justify-end gap-1" : "flex flex-wrap gap-2"}
      data-guide={compact ? "console-request-row-actions" : "console-request-actions"}
    >
      {compact ? (
        <>
          <Button variant="ghost" onPress={() => setOpen("ask")} data-guide="console-row-ask">
            <MessageSquare aria-hidden />
            <FormattedMessage {...messages.askShort} />
            {which}
          </Button>
          <Button
            variant="ghost"
            onPress={() => setOpen("decline")}
            data-guide="console-row-decline"
          >
            <X aria-hidden />
            <FormattedMessage {...messages.decline} />
            {which}
          </Button>
          <Button
            variant="primary"
            onPress={() => setOpen("approve")}
            data-guide="console-row-approve"
          >
            <Check aria-hidden />
            <FormattedMessage {...messages.approve} />
            {which}
          </Button>
        </>
      ) : (
        <>
          <Button variant="primary" onPress={() => setOpen("approve")} data-guide="console-approve">
            <Check aria-hidden />
            <FormattedMessage {...messages.approve} />
          </Button>
          <Button onPress={() => setOpen("ask")} data-guide="console-ask">
            <MessageSquare aria-hidden />
            <FormattedMessage {...messages.ask} />
          </Button>
          <Button variant="danger" onPress={() => setOpen("decline")} data-guide="console-decline">
            <X aria-hidden />
            <FormattedMessage {...messages.decline} />
          </Button>
        </>
      )}
      {open === "approve" && <ApproveDialog request={request} close={close} />}
      {(open === "ask" || open === "decline") && (
        <MessageDialog request={request} kind={open} close={close} />
      )}
    </div>
  );
}

const ethicsLabels = {
  approved: messages.ethicsApproved,
  pending: messages.ethicsPending,
  "not-required": messages.ethicsNotRequired,
} as const;

export function AdminRequestPage() {
  usePageGuide(TOURS["console.request"]);
  const intl = useIntl();
  const { requestId } = route.useParams();
  const detail = useQuery(adminRequestQuery(requestId));
  const handler = detail.data?.handledBy;
  const actor = useQuery({ ...actorQuery(handler ?? ""), enabled: !!handler });
  const back = { to: "/admin/requests" as const, label: <FormattedMessage {...messages.back} /> };
  if (detail.isError) {
    return (
      <ConsolePage title={<FormattedMessage {...messages.back} />} back={back}>
        <p role="alert" className="text-sm text-error-fg">
          {detail.error instanceof ApiError && detail.error.status === 404 ? (
            <FormattedMessage {...messages.notFound} />
          ) : (
            errorMessage(intl, detail.error)
          )}
        </p>
      </ConsolePage>
    );
  }
  const request = detail.data;
  if (!request) {
    return (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  }
  const when = (value: string | null) => formatWhen(intl, value, "");
  const open = isOpen(request);
  return (
    <ConsolePage
      title={request.projectTitle}
      badges={<RequestStatusBadge status={request.status} />}
      help={intl.formatMessage(fromMessage, {
        name: request.requesterName,
        institution: request.institution,
        when: when(request.createdAt),
      })}
      back={back}
      actions={open && <RequestActions request={request} />}
      guide="console-request"
    >
      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <Panel
          title={<FormattedMessage {...messages.details} />}
          labelledBy="request-details"
          bodyClassName="p-4"
        >
          <dl className="flex flex-col gap-3">
            <Fact label={intl.formatMessage(messages.summary)}>
              <span className="whitespace-pre-wrap">{request.summary}</span>
            </Fact>
            <Fact label={intl.formatMessage(messages.modalities)}>
              {request.modalities.length > 0
                ? intl.formatList(request.modalities, { type: "unit" })
                : intl.formatMessage(messages.formsOnly)}
            </Fact>
            <Fact label={intl.formatMessage(messages.dataVolume)}>{request.dataVolume}</Fact>
            <Fact label={intl.formatMessage(messages.annotators)}>
              {intl.formatNumber(request.annotators)}
            </Fact>
            <Fact label={intl.formatMessage(messages.ethics)}>
              {intl.formatMessage(ethicsLabels[request.ethics])}
            </Fact>
            <Fact label={intl.formatMessage(messages.duration)}>{request.duration}</Fact>
            <Fact label={intl.formatMessage(messages.support)}>
              {intl.formatMessage(supportMessages[request.support])}
            </Fact>
          </dl>
        </Panel>
        <div className="flex min-h-0 flex-col gap-3 overflow-auto">
          <section
            aria-labelledby="request-requester"
            className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-4"
          >
            <h2 id="request-requester" className="text-sm font-semibold">
              <FormattedMessage {...messages.requester} />
            </h2>
            <dl className="flex flex-col gap-2">
              <Fact label={intl.formatMessage(messages.requester)}>{request.requesterName}</Fact>
              <Fact label={intl.formatMessage(messages.institution)}>{request.institution}</Fact>
              <Fact label={intl.formatMessage(messages.email)}>
                <span className="break-all" data-guide="console-request-email">
                  {request.email}
                </span>
              </Fact>
              <Fact label={intl.formatMessage(messages.received)}>{when(request.createdAt)}</Fact>
              {request.handledAt && (
                <Fact label={intl.formatMessage(messages.handled)}>
                  {request.handledBy
                    ? intl.formatMessage(handledBy, {
                        when: when(request.handledAt),
                        who: actor.data ?? request.handledBy.slice(0, 8),
                      })
                    : when(request.handledAt)}
                </Fact>
              )}
              {request.reply && (
                <Fact label={intl.formatMessage(messages.reply)}>
                  <span className="whitespace-pre-wrap">{request.reply}</span>
                </Fact>
              )}
              {request.status === "approved" && (
                <Fact label={intl.formatMessage(messages.project)}>
                  {request.projectId ? (
                    <Link
                      to="/admin/projects/$projectId"
                      params={{ projectId: request.projectId }}
                      className="rounded-control underline underline-offset-2 outline-none focus-visible:focus-ring"
                      data-guide="console-request-project"
                    >
                      <FormattedMessage {...messages.openProject} />
                    </Link>
                  ) : (
                    intl.formatMessage(messages.projectDeleted)
                  )}
                </Fact>
              )}
            </dl>
          </section>
          {open && <RequestSummary requestId={request.id} />}
        </div>
      </div>
    </ConsolePage>
  );
}
