import { useQuery } from "@tanstack/react-query";
import { Link, Outlet } from "@tanstack/react-router";
import {
  Activity,
  Cpu,
  FolderKanban,
  Inbox,
  Puzzle,
  Radio,
  ScrollText,
  Users,
  Wrench,
} from "lucide-react";
import type { ReactNode } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { consoleSettingsQuery } from "./data.ts";

const messages = defineMessages({
  title: { id: "admin.title", defaultMessage: "Console" },
  intro: {
    id: "admin.intro",
    defaultMessage:
      "Instance administration from plaintext metadata only: no patient data, names or keys reach this console.",
  },
  nav: { id: "admin.nav", defaultMessage: "Console sections" },
  projects: { id: "admin.nav.projects", defaultMessage: "Projects" },
  requests: { id: "admin.nav.requests", defaultMessage: "Requests" },
  users: { id: "admin.nav.users", defaultMessage: "Users" },
  processors: { id: "admin.nav.processors", defaultMessage: "Processors" },
  plugins: { id: "admin.nav.plugins", defaultMessage: "Plugins" },
  health: { id: "admin.nav.health", defaultMessage: "Instance health" },
  activity: { id: "admin.nav.activity", defaultMessage: "Live users" },
  maintenance: { id: "admin.nav.maintenance", defaultMessage: "Maintenance" },
  audit: { id: "admin.nav.audit", defaultMessage: "Audit log" },
});

const unread = defineMessage<{ count: number }>({
  id: "admin.nav.unread",
  defaultMessage: "{count, plural, one {# unread request} other {# unread requests}}",
});

/** New requests this superadmin has not seen in the inbox, polled every minute. */
function UnreadCount() {
  const intl = useIntl();
  const settings = useQuery(consoleSettingsQuery);
  const count = settings.data?.unreadRequests ?? 0;
  if (!count) return null;
  return (
    <span
      className="ms-0.5 inline-flex min-w-5 items-center justify-center rounded-full bg-ash-600 px-1.5 text-xs font-medium text-on-fill tabular-nums"
      data-guide="console-unread"
    >
      <span aria-hidden>{intl.formatNumber(count)}</span>
      <span className="sr-only">{intl.formatMessage(unread, { count })}</span>
    </span>
  );
}

function NavLink({
  to,
  guide,
  children,
}: {
  to:
    | "/admin/projects"
    | "/admin/requests"
    | "/admin/users"
    | "/admin/processors"
    | "/admin/plugins"
    | "/admin/health"
    | "/admin/activity"
    | "/admin/maintenance"
    | "/admin/audit";
  guide: string;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      data-guide={guide}
      className="inline-flex h-control items-center gap-1.5 rounded-control px-2 text-sm text-fg-muted outline-none hover:bg-subtle hover:text-fg focus-visible:focus-ring aria-[current=page]:bg-ash-50 aria-[current=page]:font-medium aria-[current=page]:text-ash-700 [&_svg]:size-4"
    >
      {children}
    </Link>
  );
}

/** The superadmin console's frame (spec §13): a section nav above the page. */
export function AdminLayout() {
  const intl = useIntl();
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4" data-guide="console">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
        </h1>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </header>
      <nav
        aria-label={intl.formatMessage(messages.nav)}
        className="flex flex-wrap gap-1 border-b border-line pb-2"
      >
        <NavLink to="/admin/projects" guide="console-nav-projects">
          <FolderKanban aria-hidden />
          <FormattedMessage {...messages.projects} />
        </NavLink>
        <NavLink to="/admin/requests" guide="console-nav-requests">
          <Inbox aria-hidden />
          <FormattedMessage {...messages.requests} />
          <UnreadCount />
        </NavLink>
        <NavLink to="/admin/users" guide="console-nav-users">
          <Users aria-hidden />
          <FormattedMessage {...messages.users} />
        </NavLink>
        <NavLink to="/admin/processors" guide="console-nav-processors">
          <Cpu aria-hidden />
          <FormattedMessage {...messages.processors} />
        </NavLink>
        <NavLink to="/admin/plugins" guide="console-nav-plugins">
          <Puzzle aria-hidden />
          <FormattedMessage {...messages.plugins} />
        </NavLink>
        <NavLink to="/admin/health" guide="console-nav-health">
          <Activity aria-hidden />
          <FormattedMessage {...messages.health} />
        </NavLink>
        <NavLink to="/admin/activity" guide="console-nav-activity">
          <Radio aria-hidden />
          <FormattedMessage {...messages.activity} />
        </NavLink>
        <NavLink to="/admin/maintenance" guide="console-nav-maintenance">
          <Wrench aria-hidden />
          <FormattedMessage {...messages.maintenance} />
        </NavLink>
        <NavLink to="/admin/audit" guide="console-nav-audit">
          <ScrollText aria-hidden />
          <FormattedMessage {...messages.audit} />
        </NavLink>
      </nav>
      <Outlet />
    </div>
  );
}
