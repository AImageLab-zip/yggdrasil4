/**
 * A superadmin's actions on a project (spec §13): quotas, status changes and deletion by
 * crypto-shredding, each behind a confirmation dialog.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button, Dialog, Modal, NumberField, TextField } from "@yggdrasil/ui";
import { Archive, Ban, CalendarClock, Gauge, Lock, Play, Trash2, Unlock } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { Form } from "react-aria-components";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { errorMessage } from "../errors.ts";
import { statusMessages } from "../projects/ProjectBadges.tsx";
import { toasts } from "../toasts.ts";
import {
  type AdminProject,
  deleteProject,
  type StatusAction,
  sendEndNotice,
  setStatus,
  statusActions,
  updateQuotas,
} from "./data.ts";
import { GIB } from "./format.ts";

const messages = defineMessages({
  cancel: { id: "admin.actions.cancel", defaultMessage: "Cancel" },
  quotas: { id: "admin.actions.quotas", defaultMessage: "Quotas" },
  quotasTitle: { id: "admin.actions.quotasTitle", defaultMessage: "Change quotas" },
  quotasText: {
    id: "admin.actions.quotasText",
    defaultMessage:
      "A quota below the current usage refuses new writes only; nothing stored is removed.",
  },
  storage: { id: "admin.actions.storage", defaultMessage: "Storage" },
  members: { id: "admin.actions.members", defaultMessage: "Members" },
  processors: { id: "admin.actions.processors", defaultMessage: "Processors" },
  save: { id: "admin.actions.save", defaultMessage: "Save quotas" },
  saved: { id: "admin.actions.saved", defaultMessage: "Quotas saved." },
  delete: { id: "admin.actions.delete", defaultMessage: "Delete" },
  deleteTitle: { id: "admin.actions.deleteTitle", defaultMessage: "Delete this project?" },
  deleteText: {
    id: "admin.actions.deleteText",
    defaultMessage:
      "Deletion is crypto-shredding: every wrapped key, signed record, sealed key and encrypted text of the project is destroyed at once, so its stored data can never be decrypted again. The objects are then purged from storage. Only the audit chains remain. This cannot be undone.",
  },
  deleteConfirm: { id: "admin.actions.deleteConfirm", defaultMessage: "Delete project" },
  deleted: { id: "admin.actions.deleted", defaultMessage: "Project deleted." },
  statusChanged: { id: "admin.actions.statusChanged", defaultMessage: "Status changed." },
});

const confirmLabel = defineMessage<{ slug: string }>({
  id: "admin.actions.confirmLabel",
  defaultMessage: "Type the slug {slug} to confirm",
});

interface ActionCopy {
  readonly button: MessageDescriptor;
  readonly title: MessageDescriptor;
  readonly text: MessageDescriptor;
  readonly confirm: MessageDescriptor;
  readonly icon: typeof Lock;
}

const statusCopy = {
  "read-only": {
    icon: Lock,
    ...defineMessages({
      button: { id: "admin.actions.readOnly", defaultMessage: "Set read-only" },
      title: { id: "admin.actions.readOnlyTitle", defaultMessage: "Set this project read-only?" },
      text: {
        id: "admin.actions.readOnlyText",
        defaultMessage:
          "Members keep reading the project, but nobody can upload, annotate or run processors until it is made active again.",
      },
      confirm: { id: "admin.actions.readOnlyConfirm", defaultMessage: "Set read-only" },
    }),
  },
  active: {
    icon: Unlock,
    ...defineMessages({
      button: { id: "admin.actions.activate", defaultMessage: "Make active" },
      title: { id: "admin.actions.activateTitle", defaultMessage: "Allow writes again?" },
      text: {
        id: "admin.actions.activateText",
        defaultMessage:
          "Members with the permissions can upload, annotate and run processors again.",
      },
      confirm: { id: "admin.actions.activateConfirm", defaultMessage: "Make active" },
    }),
  },
  archived: {
    icon: Archive,
    ...defineMessages({
      button: { id: "admin.actions.archive", defaultMessage: "Archive" },
      title: { id: "admin.actions.archiveTitle", defaultMessage: "Archive this project?" },
      text: {
        id: "admin.actions.archiveText",
        defaultMessage:
          "Members can only read: no data, annotation, member or manifest changes. An archived project can later be made read-only.",
      },
      confirm: { id: "admin.actions.archiveConfirm", defaultMessage: "Archive" },
    }),
  },
  suspended: {
    icon: Ban,
    ...defineMessages({
      button: { id: "admin.actions.suspend", defaultMessage: "Suspend" },
      title: { id: "admin.actions.suspendTitle", defaultMessage: "Suspend this project?" },
      text: {
        id: "admin.actions.suspendText",
        defaultMessage:
          "Nobody can open, read or write the project until it is resumed. Resuming restores the status it has now.",
      },
      confirm: { id: "admin.actions.suspendConfirm", defaultMessage: "Suspend" },
    }),
  },
  resume: {
    icon: Play,
    ...defineMessages({
      button: { id: "admin.actions.resume", defaultMessage: "Resume" },
      title: { id: "admin.actions.resumeTitle", defaultMessage: "Resume this project?" },
      text: {
        id: "admin.actions.resumeText",
        defaultMessage: "The project returns to the status it had when it was suspended:",
      },
      confirm: { id: "admin.actions.resumeConfirm", defaultMessage: "Resume" },
    }),
  },
} satisfies Record<StatusAction, ActionCopy>;

export function ActionDialog({
  title,
  isOpen,
  close,
  guide,
  alert = false,
  className,
  children,
}: {
  title: string;
  isOpen: boolean;
  close: () => void;
  guide: string;
  alert?: boolean;
  /** For the modal, for example a scrolling height limit for long forms. */
  className?: string;
  children: ReactNode;
}) {
  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => !open && close()}
      data-guide={guide}
      {...(className && { className })}
    >
      <Dialog title={title} role={alert ? "alertdialog" : "dialog"}>
        {children}
      </Dialog>
    </Modal>
  );
}

export function Footer({ close, children }: { close: () => void; children: ReactNode }) {
  return (
    <div className="flex justify-end gap-2">
      <Button variant="ghost" onPress={close}>
        <FormattedMessage {...messages.cancel} />
      </Button>
      {children}
    </div>
  );
}

export function Failure({ error }: { error: unknown }) {
  const intl = useIntl();
  if (!error) return null;
  return (
    <p role="alert" className="text-sm text-error-fg">
      {errorMessage(intl, error)}
    </p>
  );
}

function StatusDialog({
  project,
  action,
  close,
}: {
  project: AdminProject;
  action: StatusAction;
  close: () => void;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const copy = statusCopy[action];
  const change = useMutation({
    mutationFn: () => setStatus(queryClient, project, action),
    onSuccess: () => {
      toasts.add(
        { title: intl.formatMessage(messages.statusChanged), tone: "ok" },
        { timeout: 5000 },
      );
      close();
    },
  });
  return (
    <ActionDialog
      title={intl.formatMessage(copy.title)}
      isOpen
      close={close}
      guide="console-status-dialog"
      alert={action === "suspended"}
    >
      <p className="text-sm">
        <FormattedMessage {...copy.text} />
        {action === "resume" && project.resumeStatus && (
          <> {intl.formatMessage(statusMessages[project.resumeStatus])}.</>
        )}
      </p>
      <Failure error={change.error} />
      <Footer close={close}>
        <Button
          variant={action === "suspended" ? "danger" : "primary"}
          onPress={() => change.mutate()}
          isPending={change.isPending}
        >
          <FormattedMessage {...copy.confirm} />
        </Button>
      </Footer>
    </ActionDialog>
  );
}

function QuotasDialog({ project, close }: { project: AdminProject; close: () => void }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [storage, setStorage] = useState(project.quotas.storageBytes / GIB);
  const [members, setMembers] = useState(project.quotas.members);
  const [processors, setProcessors] = useState(project.quotas.processors);
  const save = useMutation({
    mutationFn: () =>
      updateQuotas(queryClient, project.id, {
        storageBytes: Math.round(storage * GIB),
        members,
        processors,
      }),
    onSuccess: () => {
      toasts.add({ title: intl.formatMessage(messages.saved), tone: "ok" }, { timeout: 5000 });
      close();
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  return (
    <ActionDialog
      title={intl.formatMessage(messages.quotasTitle)}
      isOpen
      close={close}
      guide="console-quotas-dialog"
    >
      <Form onSubmit={onSubmit} className="flex flex-col gap-3">
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.quotasText} />
        </p>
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
        <Failure error={save.error} />
        <Footer close={close}>
          <Button type="submit" variant="primary" isPending={save.isPending}>
            <FormattedMessage {...messages.save} />
          </Button>
        </Footer>
      </Form>
    </ActionDialog>
  );
}

function DeleteDialog({ project, close }: { project: AdminProject; close: () => void }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [typed, setTyped] = useState("");
  const remove = useMutation({
    mutationFn: () => deleteProject(queryClient, project.id, typed),
    onSuccess: async () => {
      toasts.add({ title: intl.formatMessage(messages.deleted), tone: "ok" }, { timeout: 5000 });
      close();
      await navigate({ to: "/admin/projects" });
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (typed === project.slug) remove.mutate();
  };
  return (
    <ActionDialog
      title={intl.formatMessage(messages.deleteTitle)}
      isOpen
      close={close}
      guide="console-delete-dialog"
      alert
    >
      <Form onSubmit={onSubmit} className="flex flex-col gap-3">
        <p className="text-sm">
          <FormattedMessage {...messages.deleteText} />
        </p>
        <TextField
          label={intl.formatMessage(confirmLabel, { slug: project.slug })}
          value={typed}
          onChange={setTyped}
          mono
          autoComplete="off"
          data-guide="console-delete-confirm"
        />
        <Failure error={remove.error} />
        <Footer close={close}>
          <Button
            type="submit"
            variant="danger"
            isDisabled={typed !== project.slug}
            isPending={remove.isPending}
          >
            <Trash2 aria-hidden />
            <FormattedMessage {...messages.deleteConfirm} />
          </Button>
        </Footer>
      </Form>
    </ActionDialog>
  );
}

type Open =
  | { kind: "status"; action: StatusAction }
  | { kind: "quotas" }
  | { kind: "end" }
  | { kind: "delete" };

const endMessages = defineMessages({
  button: { id: "admin.actions.endNotice", defaultMessage: "Announce the end" },
  title: { id: "admin.actions.endTitle", defaultMessage: "Announce the project's end" },
  text: {
    id: "admin.actions.endText",
    defaultMessage:
      "Emails the project's admins that the project ends on this day and its data is then deleted, so that they can export what they need first, as the terms of use promise. Deleting the project stays a separate step.",
  },
  date: { id: "admin.actions.endDate", defaultMessage: "The project ends on" },
  send: { id: "admin.actions.endSend", defaultMessage: "Email the admins" },
});

const endSent = defineMessage<{ count: number }>({
  id: "admin.actions.endSent",
  defaultMessage: "{count, plural, one {# admin} other {# admins}} will get the notice.",
});

function EndNoticeDialog({ project, close }: { project: AdminProject; close: () => void }) {
  const intl = useIntl();
  const [day, setDay] = useState("");
  const send = useMutation({
    mutationFn: () => sendEndNotice(project.id, day),
    onSuccess: (count) => {
      toasts.add({ title: intl.formatMessage(endSent, { count }), tone: "ok" }, { timeout: 5000 });
      close();
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (day) send.mutate();
  };
  return (
    <ActionDialog
      title={intl.formatMessage(endMessages.title)}
      isOpen
      close={close}
      guide="console-end-dialog"
    >
      <Form onSubmit={onSubmit} className="flex flex-col gap-3">
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...endMessages.text} />
        </p>
        <TextField
          type="date"
          label={intl.formatMessage(endMessages.date)}
          value={day}
          onChange={setDay}
          isRequired
        />
        <Failure error={send.error} />
        <Footer close={close}>
          <Button type="submit" variant="primary" isPending={send.isPending}>
            <FormattedMessage {...endMessages.send} />
          </Button>
        </Footer>
      </Form>
    </ActionDialog>
  );
}

/** The action buttons of a project's console page, and the dialog of the one pressed. */
export function ProjectActions({ project }: { project: AdminProject }) {
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  return (
    <div className="flex flex-wrap gap-2" data-guide="console-project-actions">
      <Button onPress={() => setOpen({ kind: "quotas" })} data-guide="console-quotas">
        <Gauge aria-hidden />
        <FormattedMessage {...messages.quotas} />
      </Button>
      {statusActions(project).map((action) => {
        const { icon: Icon, button } = statusCopy[action];
        return (
          <Button
            key={action}
            onPress={() => setOpen({ kind: "status", action })}
            data-guide={`console-status-${action}`}
          >
            <Icon aria-hidden />
            <FormattedMessage {...button} />
          </Button>
        );
      })}
      <Button onPress={() => setOpen({ kind: "end" })} data-guide="console-end-notice">
        <CalendarClock aria-hidden />
        <FormattedMessage {...endMessages.button} />
      </Button>
      <Button
        variant="danger"
        onPress={() => setOpen({ kind: "delete" })}
        data-guide="console-delete"
      >
        <Trash2 aria-hidden />
        <FormattedMessage {...messages.delete} />
      </Button>
      {open?.kind === "status" && (
        <StatusDialog project={project} action={open.action} close={close} />
      )}
      {open?.kind === "quotas" && <QuotasDialog project={project} close={close} />}
      {open?.kind === "end" && <EndNoticeDialog project={project} close={close} />}
      {open?.kind === "delete" && <DeleteDialog project={project} close={close} />}
    </div>
  );
}
