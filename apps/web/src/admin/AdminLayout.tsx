import { Link, Outlet } from "@tanstack/react-router";
import { Activity, FolderKanban, Inbox, ScrollText, Users } from "lucide-react";
import type { ReactNode } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";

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
  health: { id: "admin.nav.health", defaultMessage: "Instance health" },
  audit: { id: "admin.nav.audit", defaultMessage: "Audit log" },
});

function NavLink({
  to,
  guide,
  children,
}: {
  to: "/admin/projects" | "/admin/requests" | "/admin/users" | "/admin/health" | "/admin/audit";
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
        </NavLink>
        <NavLink to="/admin/users" guide="console-nav-users">
          <Users aria-hidden />
          <FormattedMessage {...messages.users} />
        </NavLink>
        <NavLink to="/admin/health" guide="console-nav-health">
          <Activity aria-hidden />
          <FormattedMessage {...messages.health} />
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
