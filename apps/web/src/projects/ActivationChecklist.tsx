/**
 * Why a project is not active yet (spec §8, architecture §4: it becomes active once two admins
 * of its log hold the current epoch's key, or one in an open project, whose key the server's
 * escrow keeps), as a checklist on the project home: the manifest, a site, the project key and,
 * unless the project is open, a second admin, each with its state and the step that does it.
 * The project home shows it while the project is `shell` or `keyed`.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, Circle } from "lucide-react";
import type { ReactNode } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import type { StepId } from "../wizard/steps.ts";
import { type Project, sitesQuery } from "./data.ts";
import { membersQuery } from "./members.ts";

const messages = defineMessages({
  title: { id: "activation.title", defaultMessage: "Before the project is active" },
  text: {
    id: "activation.text",
    defaultMessage:
      "Members can upload and annotate once the project is active: when two admins hold its key.",
  },
  textOpen: {
    id: "activation.textOpen",
    defaultMessage:
      "Members can upload and annotate once the project is active: when its key exists. The server keeps a copy of the key, so one admin is enough.",
  },
  manifest: { id: "activation.manifest", defaultMessage: "Manifest published" },
  manifestTodo: { id: "activation.manifestTodo", defaultMessage: "Review and publish" },
  site: { id: "activation.site", defaultMessage: "At least one site" },
  siteTodo: { id: "activation.siteTodo", defaultMessage: "Add a site" },
  keys: { id: "activation.keys", defaultMessage: "Project key created" },
  keysTodo: { id: "activation.keysTodo", defaultMessage: "Create the project key" },
  admin: { id: "activation.admin", defaultMessage: "A second admin holds the key" },
  adminTodo: { id: "activation.adminTodo", defaultMessage: "Invite a second admin" },
  done: { id: "activation.done", defaultMessage: "Done" },
  todo: { id: "activation.todo", defaultMessage: "To do" },
});

const holdingMessage = defineMessage<{ holding: number }>({
  id: "activation.holding",
  defaultMessage:
    "{holding, plural, =0 {No admin holds it yet} one {# admin holds it} other {# admins hold it}}",
});

function Item({
  done,
  label,
  detail,
  link,
  guide,
}: {
  done: boolean;
  label: ReactNode;
  detail?: ReactNode;
  link?: ReactNode;
  guide: string;
}) {
  const intl = useIntl();
  const Icon = done ? CheckCircle2 : Circle;
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm" data-guide={guide}>
      <Icon aria-hidden className={done ? "size-4 text-ok-fg" : "size-4 text-fg-muted"} />
      <span className="sr-only">{intl.formatMessage(done ? messages.done : messages.todo)}</span>
      <span className={done ? "text-fg-muted" : "font-medium"}>{label}</span>
      {detail && <span className="text-fg-muted">{detail}</span>}
      {!done && link}
    </li>
  );
}

export function ActivationChecklist({ project }: { project: Project }) {
  const permissions = project.membership?.permissions ?? [];
  const canSetUp = permissions.includes("manifest.edit");
  const canManage = permissions.includes("members.manage");
  const sites = useQuery(sitesQuery(project.id));
  const members = useQuery({ ...membersQuery(project.id), enabled: canManage });
  if (project.status !== "shell" && project.status !== "keyed") return null;
  const holding = (members.data ?? []).filter(
    (m) => m.role === "admin" && m.state === "active",
  ).length;
  const step = (to: StepId, label: ReactNode) =>
    canSetUp ? (
      <Link
        to="/projects/$projectId/setup"
        params={{ projectId: project.id }}
        search={{ step: to }}
        className="rounded-control underline outline-none focus-visible:focus-ring"
      >
        {label}
      </Link>
    ) : undefined;
  return (
    <section
      className="flex flex-col gap-2 rounded-panel border border-warn/40 bg-warn/10 p-4"
      aria-labelledby="activation-title"
      data-guide="activation-checklist"
    >
      <h2 id="activation-title" className="text-sm font-semibold">
        <FormattedMessage {...messages.title} />
      </h2>
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...(project.open ? messages.textOpen : messages.text)} />
      </p>
      <ul className="flex flex-col gap-1.5">
        <Item
          guide="activation-manifest"
          done={(project.manifestVersion ?? 0) > 0}
          label={<FormattedMessage {...messages.manifest} />}
          link={step("review", <FormattedMessage {...messages.manifestTodo} />)}
        />
        <Item
          guide="activation-site"
          done={!!sites.data?.length}
          label={<FormattedMessage {...messages.site} />}
          link={step("basics", <FormattedMessage {...messages.siteTodo} />)}
        />
        <Item
          guide="activation-keys"
          done={project.epoch > 0}
          label={<FormattedMessage {...messages.keys} />}
          link={step("keys", <FormattedMessage {...messages.keysTodo} />)}
        />
        {!project.open && (
          <Item
            guide="activation-admin"
            done={false}
            label={<FormattedMessage {...messages.admin} />}
            detail={
              members.data && project.epoch > 0 ? (
                <FormattedMessage {...holdingMessage} values={{ holding }} />
              ) : undefined
            }
            link={step("members", <FormattedMessage {...messages.adminTodo} />)}
          />
        )}
      </ul>
    </section>
  );
}
