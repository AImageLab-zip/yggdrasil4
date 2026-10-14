/**
 * The project's exports (spec §14): status, progress (objects and bytes), size, parts, expiry,
 * downloads, who started it, where it is stored and which worker decrypts it; polled while one is
 * unfinished. Actions: Copy link (the sealed copy opened in the crypto worker, with the curl
 * command), Replace link (the old one stops), Revoke (the link stops and the files are deleted),
 * Cancel while it runs, Delete for a draft whose creation was interrupted.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, type BadgeTone, Button, Checkbox, Dialog, EmptyState, Modal } from "@yggdrasil/ui";
import { useState } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type MessageDescriptor,
  useIntl,
} from "react-intl";
import { formatBytes } from "../admin/format.ts";
import { errorMessage } from "../errors.ts";
import type { Project } from "../projects/data.ts";
import { membersQuery } from "../projects/members.ts";
import {
  cancelExport,
  draftInProgress,
  type ExportRow,
  type ExportStatus,
  exportErrorQuery,
  exportsQuery,
  exportWorkersQuery,
  linkQuery,
  revokeExport,
  type SharedLink,
  setLink,
  UNFINISHED,
  workerDescriptorOf,
} from "./api.ts";
import { LinkFields } from "./LinkFields.tsx";

const messages = defineMessages({
  title: { id: "export.list.title", defaultMessage: "Exports" },
  none: { id: "export.list.none", defaultMessage: "No exports yet." },
  noneNext: {
    id: "export.list.noneNext",
    defaultMessage: "Exports you start appear here, with their progress and link.",
  },
  loading: { id: "export.list.loading", defaultMessage: "Loading the exports…" },
  copyLink: { id: "export.list.copyLink", defaultMessage: "Copy link" },
  replaceLink: { id: "export.list.replaceLink", defaultMessage: "Replace link" },
  revoke: { id: "export.list.revoke", defaultMessage: "Revoke" },
  cancel: { id: "export.list.cancel", defaultMessage: "Cancel" },
  close: { id: "export.list.close", defaultMessage: "Close" },
  keep: { id: "export.list.keep", defaultMessage: "Keep it" },
  delete: { id: "export.list.delete", defaultMessage: "Delete" },
  operatorVisible: {
    id: "export.list.operatorVisible",
    defaultMessage: "Visible to this server's operator",
  },
  host: { id: "export.list.host", defaultMessage: "On this server" },
  workerStorage: { id: "export.list.workerStorage", defaultMessage: "On the worker's storage" },
  linkTitle: { id: "export.link.title", defaultMessage: "Export link" },
  linkText: {
    id: "export.link.text",
    defaultMessage:
      "Anyone with this link downloads the archive without signing in, until it expires or is revoked. Share it only with the people who should have the data.",
  },
  linkTextProtected: {
    id: "export.link.textProtected",
    defaultMessage:
      "Anyone with this link and its code downloads the archive without signing in, until it expires or is revoked. Share them only with the people who should have the data.",
  },
  protectNew: { id: "export.replace.protect", defaultMessage: "Protect the new link with a code" },
  protectedBadge: { id: "export.list.protected", defaultMessage: "Link with a code" },
  replaceTitle: { id: "export.replace.title", defaultMessage: "Replace the link?" },
  replaceText: {
    id: "export.replace.text",
    defaultMessage: "The current link stops working at once. People who have it need the new one.",
  },
  revokeTitle: { id: "export.revoke.title", defaultMessage: "Revoke this export?" },
  revokeText: {
    id: "export.revoke.text",
    defaultMessage:
      "The link stops working at once and the archive's files are deleted. This cannot be undone.",
  },
  cancelTitle: { id: "export.cancel.title", defaultMessage: "Cancel this export?" },
  cancelText: {
    id: "export.cancel.text",
    defaultMessage: "The worker stops and the parts stored so far are deleted.",
  },
  deleteTitle: { id: "export.delete.title", defaultMessage: "Delete this draft?" },
  deleteText: {
    id: "export.delete.text",
    defaultMessage:
      "Its creation was interrupted before it started. Deleting it lets you start the export again.",
  },
  failed: { id: "export.list.failedDetails", defaultMessage: "The worker reported:" },
});

const creatingMessage = defineMessage({
  id: "export.state.creating",
  defaultMessage: "Being created",
});

const statusMessages = defineMessages<ExportStatus>({
  draft: { id: "export.state.draft", defaultMessage: "Interrupted" },
  queued: { id: "export.state.queued", defaultMessage: "Queued" },
  claimed: { id: "export.state.claimed", defaultMessage: "Starting" },
  running: { id: "export.state.running", defaultMessage: "Packaging" },
  uploading: { id: "export.state.uploading", defaultMessage: "Packaging" },
  ready: { id: "export.state.ready", defaultMessage: "Ready" },
  expired: { id: "export.state.expired", defaultMessage: "Expired" },
  revoked: { id: "export.state.revoked", defaultMessage: "Revoked" },
  failed: { id: "export.state.failed", defaultMessage: "Failed" },
  cancelled: { id: "export.state.cancelled", defaultMessage: "Cancelled" },
});

const TONES: Record<ExportStatus, BadgeTone> = {
  draft: "warn",
  queued: "info",
  claimed: "info",
  running: "info",
  uploading: "info",
  ready: "ok",
  expired: "neutral",
  revoked: "neutral",
  failed: "error",
  cancelled: "neutral",
};

const startedBy = defineMessage<{ when: string; who: string }>({
  id: "export.list.startedBy",
  defaultMessage: "{when}, by {who}",
});
const progressMessage = defineMessage<{ done: number; total: number; bytes: string; of: string }>({
  id: "export.list.progress",
  defaultMessage: "{done} of {total} objects · {bytes} of {of}",
});
const sizeMessage = defineMessage<{ size: string; parts: number }>({
  id: "export.list.size",
  defaultMessage: "{size} in {parts, plural, one {# part} other {# parts}}",
});
const expiresMessage = defineMessage<{ date: string }>({
  id: "export.list.expires",
  defaultMessage: "Expires {date}",
});
const downloadsMessage = defineMessage<{ count: number }>({
  id: "export.list.downloads",
  defaultMessage: "{count, plural, =0 {No downloads} one {# download} other {# downloads}}",
});
const workerMessage = defineMessage<{ name: string }>({
  id: "export.list.worker",
  defaultMessage: "Decrypted by {name}",
});

type Action = { kind: "link" | "replace" | "revoke" | "cancel" | "delete"; row: ExportRow };

function LinkDialog({
  project,
  row,
  link: given,
  onClose,
}: {
  project: Project;
  row: ExportRow;
  link?: SharedLink;
  onClose: () => void;
}) {
  const intl = useIntl();
  const opened = useQuery({ ...linkQuery(project.id, row), enabled: given === undefined });
  const link = given ?? opened.data;
  return (
    <Modal isOpen onOpenChange={(open) => !open && onClose()} data-guide="export-link-dialog">
      <Dialog title={intl.formatMessage(messages.linkTitle)} className="max-w-2xl">
        <p className="text-sm">
          <FormattedMessage
            {...(link?.code || row.linkProtected ? messages.linkTextProtected : messages.linkText)}
          />
        </p>
        {opened.error && (
          <p role="alert" className="text-sm text-error-fg">
            {errorMessage(intl, opened.error)}
          </p>
        )}
        {link && (
          <LinkFields
            link={link.url}
            code={link.code}
            parts={row.status === "ready" ? Math.max(row.parts.length, 1) : undefined}
          />
        )}
        <div className="flex justify-end">
          <Button variant="primary" onPress={onClose} data-guide="export-link-close">
            <FormattedMessage {...messages.close} />
          </Button>
        </div>
      </Dialog>
    </Modal>
  );
}

function ConfirmDialog({
  project,
  action,
  onClose,
  onLink,
}: {
  project: Project;
  action: Action;
  onClose: () => void;
  onLink: (row: ExportRow, link: SharedLink) => void;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { kind, row } = action;
  const [protect, setProtect] = useState(row.linkProtected);
  const run = useMutation({
    mutationFn: async () => {
      if (kind === "replace") return setLink(queryClient, project.id, row.id, { protect });
      if (kind === "revoke") await revokeExport(queryClient, project.id, row.id);
      else await cancelExport(queryClient, project.id, row.id);
      return null;
    },
    onSuccess: (link) => {
      if (link) onLink(row, link);
      else onClose();
    },
  });
  const text: Record<Action["kind"], [MessageDescriptor, MessageDescriptor, MessageDescriptor]> = {
    replace: [messages.replaceTitle, messages.replaceText, messages.replaceLink],
    revoke: [messages.revokeTitle, messages.revokeText, messages.revoke],
    cancel: [messages.cancelTitle, messages.cancelText, messages.cancel],
    delete: [messages.deleteTitle, messages.deleteText, messages.delete],
    link: [messages.linkTitle, messages.linkText, messages.close],
  };
  const [title, body, confirm] = text[kind];
  return (
    <Modal isOpen onOpenChange={(open) => !open && onClose()} data-guide={`export-${kind}-dialog`}>
      <Dialog title={intl.formatMessage(title)} role="alertdialog">
        <p className="text-sm">{intl.formatMessage(body)}</p>
        {kind === "replace" && (
          <Checkbox isSelected={protect} onChange={setProtect} data-guide="export-replace-protect">
            {intl.formatMessage(messages.protectNew)}
          </Checkbox>
        )}
        {run.error && (
          <p role="alert" className="text-sm text-error-fg">
            {errorMessage(intl, run.error)}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onPress={onClose}>
            <FormattedMessage {...messages.keep} />
          </Button>
          <Button
            variant={kind === "replace" ? "primary" : "danger"}
            onPress={() => run.mutate()}
            isPending={run.isPending}
            data-guide={`export-${kind}-confirm`}
          >
            {intl.formatMessage(confirm)}
          </Button>
        </div>
      </Dialog>
    </Modal>
  );
}

function FailureDetails({ project, row }: { project: Project; row: ExportRow }) {
  const details = useQuery(exportErrorQuery(project.id, row));
  const entry = details.data && "entry" in details.data ? details.data.entry : undefined;
  if (!entry) return null;
  return (
    <p className="basis-full text-sm text-error-fg" data-guide="export-failure">
      <FormattedMessage {...messages.failed} /> {entry.message}
    </p>
  );
}

export function ExportsList({ project }: { project: Project }) {
  const intl = useIntl();
  const exports = useQuery(exportsQuery(project.id));
  const workers = useQuery(exportWorkersQuery(project.id));
  const members = useQuery({
    ...membersQuery(project.id),
    enabled: !!project.membership?.permissions.includes("members.manage"),
  });
  const [action, setAction] = useState<Action | null>(null);
  const [shown, setShown] = useState<{ row: ExportRow; link?: SharedLink } | null>(null);
  const emails = new Map(members.data?.map((m) => [m.userId, m.email]));
  const names = new Map(workers.data?.map((w) => [w.id, workerDescriptorOf(w).name]));
  const rows = exports.data?.items ?? [];
  const when = (value: string | null) =>
    value ? intl.formatDate(value, { dateStyle: "medium", timeStyle: "short" }) : "";
  return (
    <section className="flex flex-col gap-3" data-guide="export-list">
      <h2 className="text-lg font-semibold">
        <FormattedMessage {...messages.title} />
      </h2>
      {exports.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, exports.error)}
        </p>
      )}
      {exports.isPending ? (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.length === 0 && (
            <li>
              <EmptyState
                size="compact"
                title={<FormattedMessage {...messages.none} />}
                description={<FormattedMessage {...messages.noneNext} />}
                data-guide="export-list-empty"
              />
            </li>
          )}
          {rows.map((row) => {
            const unfinished = UNFINISHED.has(row.status);
            // A draft another tab (or this one) is still filling (WP-107), not an interrupted one.
            const creating = draftInProgress(row);
            const name = names.get(row.worker) ?? row.worker.slice(0, 8);
            const linkable =
              row.status === "ready" && row.destination === "host" && row.link !== null;
            return (
              <li
                key={row.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control border border-line p-3 text-sm"
                data-guide="export-row"
                data-export={row.id}
                data-status={row.status}
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-medium">
                    {intl.formatMessage(startedBy, {
                      when: when(row.created),
                      who: emails.get(row.createdBy) ?? row.createdBy.slice(0, 8),
                    })}
                  </span>
                  <span className="text-xs text-fg-muted">
                    {intl.formatMessage(workerMessage, { name })} ·{" "}
                    {intl.formatMessage(
                      row.destination === "host" ? messages.host : messages.workerStorage,
                    )}
                  </span>
                </div>
                <Badge tone={creating ? "info" : TONES[row.status]} data-guide="export-status">
                  {intl.formatMessage(creating ? creatingMessage : statusMessages[row.status])}
                </Badge>
                {row.operatorVisible && (
                  <Badge tone="warn" data-guide="export-operator-visible">
                    {intl.formatMessage(messages.operatorVisible)}
                  </Badge>
                )}
                {row.linkProtected && row.destination === "host" && (
                  <Badge tone="info" data-guide="export-link-protected">
                    {intl.formatMessage(messages.protectedBadge)}
                  </Badge>
                )}
                <div className="flex basis-full flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
                  {row.status !== "draft" && (
                    <span data-guide="export-progress-counts">
                      {intl.formatMessage(progressMessage, {
                        done: row.progress.objects,
                        total: row.totals.objects,
                        bytes: formatBytes(intl, row.progress.bytes),
                        of: formatBytes(intl, row.totals.bytes),
                      })}
                    </span>
                  )}
                  {row.parts.length > 0 && (
                    <span data-guide="export-size">
                      {intl.formatMessage(sizeMessage, {
                        size: formatBytes(intl, row.size),
                        parts: row.parts.length,
                      })}
                    </span>
                  )}
                  {row.expires && (
                    <span data-guide="export-expires">
                      {intl.formatMessage(expiresMessage, { date: when(row.expires) })}
                    </span>
                  )}
                  {row.destination === "host" && row.ready && (
                    <span data-guide="export-downloads">
                      {intl.formatMessage(downloadsMessage, { count: row.downloads })}
                    </span>
                  )}
                </div>
                <div className="flex basis-full flex-wrap gap-2">
                  {linkable && (
                    <>
                      <Button
                        variant="primary"
                        onPress={() => setShown({ row })}
                        data-guide="export-copy-link"
                      >
                        <FormattedMessage {...messages.copyLink} />
                      </Button>
                      <Button
                        onPress={() => setAction({ kind: "replace", row })}
                        data-guide="export-replace-link"
                      >
                        <FormattedMessage {...messages.replaceLink} />
                      </Button>
                    </>
                  )}
                  {row.status === "ready" && (
                    <Button
                      variant="danger"
                      onPress={() => setAction({ kind: "revoke", row })}
                      data-guide="export-revoke"
                    >
                      <FormattedMessage {...messages.revoke} />
                    </Button>
                  )}
                  {unfinished && (
                    <Button
                      variant="danger"
                      onPress={() => setAction({ kind: "cancel", row })}
                      data-guide="export-cancel"
                    >
                      <FormattedMessage {...messages.cancel} />
                    </Button>
                  )}
                  {row.status === "draft" && !creating && (
                    <Button
                      onPress={() => setAction({ kind: "delete", row })}
                      data-guide="export-delete"
                    >
                      <FormattedMessage {...messages.delete} />
                    </Button>
                  )}
                </div>
                {row.status === "failed" && <FailureDetails project={project} row={row} />}
              </li>
            );
          })}
        </ul>
      )}
      {action && (
        <ConfirmDialog
          project={project}
          action={action}
          onClose={() => setAction(null)}
          onLink={(row, link) => {
            setAction(null);
            setShown({ row, link });
          }}
        />
      )}
      {shown && (
        <LinkDialog
          project={project}
          row={shown.row}
          link={shown.link}
          onClose={() => setShown(null)}
        />
      )}
    </section>
  );
}
