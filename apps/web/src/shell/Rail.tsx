/**
 * The signed-in app's navigation rail: home, the pages of the project on screen (only those the
 * member's role may open), the console for superadmins, and at the bottom the guide offer, the
 * Help menu and the account menu. It folds to icons (`collapsed`); on a phone it opens as a
 * drawer from the layout's top bar.
 */
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useParams } from "@tanstack/react-router";
import { cn, IconButton, Lockup, Logo } from "@yggdrasil/ui";
import {
  Archive,
  BarChart3,
  Camera,
  Cpu,
  FolderKanban,
  KeyRound,
  LayoutDashboard,
  type LucideIcon,
  PackageOpen,
  PanelLeftClose,
  PanelLeftOpen,
  PanelsTopLeft,
  Settings2,
  SlidersHorizontal,
  Upload,
  Users,
} from "lucide-react";
import type { ReactNode } from "react";
import { defineMessages, FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";
import { meQuery } from "../auth/session.ts";
import { GuideOffer } from "../guides/GuideContext.tsx";
import { isVisitor, type Project, projectQuery } from "../projects/data.ts";
import { hasData, type ProjectPageKey, primaryAction, projectPages } from "../projects/home.ts";
import { StatusBadge } from "../projects/ProjectBadges.tsx";
import { AccountMenu } from "./AccountMenu.tsx";
import { DevelopedBy, InstitutionName } from "./Credit.tsx";
import { HelpMenu } from "./HelpMenu.tsx";

const messages = defineMessages({
  home: { id: "shell.home", defaultMessage: "Yggdrasil home" },
  main: { id: "shell.nav.main", defaultMessage: "Main" },
  projects: { id: "shell.nav.projects", defaultMessage: "Projects" },
  console: { id: "shell.console", defaultMessage: "Console" },
  project: { id: "shell.nav.project", defaultMessage: "Project" },
  overview: { id: "shell.nav.overview", defaultMessage: "Overview" },
  workspace: { id: "shell.nav.workspace", defaultMessage: "Workspace" },
  setUp: { id: "shell.nav.setUp", defaultMessage: "Set up" },
  upload: { id: "shell.nav.upload", defaultMessage: "Upload" },
  members: { id: "shell.nav.members", defaultMessage: "Members" },
  processors: { id: "shell.nav.processors", defaultMessage: "Processors" },
  export: { id: "shell.nav.export", defaultMessage: "Export" },
  snapshots: { id: "shell.nav.snapshots", defaultMessage: "Snapshots" },
  statistics: { id: "shell.nav.statistics", defaultMessage: "Statistics" },
  archive: { id: "shell.nav.archive", defaultMessage: "Archive" },
  keyChanges: { id: "shell.nav.keyChanges", defaultMessage: "Key changes" },
  settings: { id: "shell.nav.settings", defaultMessage: "Settings" },
  collapse: { id: "shell.rail.collapse", defaultMessage: "Collapse the menu" },
  expand: { id: "shell.rail.expand", defaultMessage: "Expand the menu" },
});

const itemClasses =
  "flex h-9 items-center gap-2.5 rounded-control px-2.5 text-sm text-fg-muted outline-none transition-colors hover:bg-subtle hover:text-fg focus-visible:focus-ring aria-[current=page]:bg-ash-50 aria-[current=page]:font-semibold aria-[current=page]:text-ash-800 [&_svg]:size-4 [&_svg]:shrink-0";

function Item({
  to,
  params,
  search,
  exact = false,
  icon: Icon,
  label,
  guide,
  collapsed,
}: {
  to: LinkProps["to"];
  params?: LinkProps["params"];
  search?: LinkProps["search"];
  exact?: boolean;
  icon: LucideIcon;
  label: MessageDescriptor;
  guide: string;
  collapsed: boolean;
}) {
  return (
    <li>
      <Link
        to={to}
        params={params}
        search={search}
        activeOptions={{ exact, includeSearch: false }}
        className={cn(itemClasses, collapsed && "justify-center px-0")}
        data-guide={guide}
      >
        <Icon aria-hidden />
        <span className={collapsed ? "sr-only" : "truncate"}>
          <FormattedMessage {...label} />
        </span>
      </Link>
    </li>
  );
}

/** Each page of a project's rail: where it goes, its icon, its name and its anchor. */
const PAGES: Record<
  ProjectPageKey,
  { to: LinkProps["to"]; icon: LucideIcon; label: MessageDescriptor; "data-guide": string }
> = {
  upload: {
    to: "/projects/$projectId/upload",
    icon: Upload,
    label: messages.upload,
    "data-guide": "project-upload",
  },
  members: {
    to: "/projects/$projectId/members",
    icon: Users,
    label: messages.members,
    "data-guide": "project-members",
  },
  processors: {
    to: "/projects/$projectId/processors",
    icon: Cpu,
    label: messages.processors,
    "data-guide": "project-processors",
  },
  export: {
    to: "/projects/$projectId/export",
    icon: PackageOpen,
    label: messages.export,
    "data-guide": "project-export",
  },
  snapshots: {
    to: "/projects/$projectId/snapshots",
    icon: Camera,
    label: messages.snapshots,
    "data-guide": "project-snapshots",
  },
  statistics: {
    to: "/projects/$projectId/statistics",
    icon: BarChart3,
    label: messages.statistics,
    "data-guide": "project-statistics",
  },
  archive: {
    to: "/projects/$projectId/archive",
    icon: Archive,
    label: messages.archive,
    "data-guide": "project-archive",
  },
  keyChanges: {
    to: "/projects/$projectId/key-changes",
    icon: KeyRound,
    label: messages.keyChanges,
    "data-guide": "project-key-changes",
  },
  manifest: {
    to: "/projects/$projectId/setup",
    icon: Settings2,
    label: messages.settings,
    "data-guide": "project-manifest",
  },
};

/** The rail's order of a project's pages. */
const ORDER: readonly ProjectPageKey[] = [
  "upload",
  "members",
  "processors",
  "export",
  "snapshots",
  "statistics",
  "archive",
  "keyChanges",
  "manifest",
];

function ProjectNav({ project, collapsed }: { project: Project; collapsed: boolean }) {
  const intl = useIntl();
  const params = { projectId: project.id };
  const visitor = isVisitor(project);
  const allowed = visitor ? [] : projectPages(project);
  const pages = ORDER.filter((page) => allowed.includes(page));
  const setUp = !visitor && primaryAction(project) === "setup";
  return (
    <section
      aria-label={intl.formatMessage(messages.project)}
      className="flex flex-col gap-1 border-t border-line pt-3"
      data-guide="project-pages"
    >
      {!collapsed && (
        <div className="flex min-w-0 flex-col gap-1 px-2.5 pb-1">
          <span className="truncate text-sm font-semibold" title={project.title}>
            {project.title}
          </span>
          <span className="flex">
            <StatusBadge status={project.status} guide="nav-project-status" />
          </span>
        </div>
      )}
      <ul className="flex flex-col gap-0.5">
        <Item
          to="/projects/$projectId"
          params={params}
          exact
          icon={LayoutDashboard}
          label={messages.overview}
          guide="nav-overview"
          collapsed={collapsed}
        />
        {hasData(project) && (
          <Item
            to="/projects/$projectId/workspace"
            params={params}
            icon={PanelsTopLeft}
            label={messages.workspace}
            guide="nav-workspace"
            collapsed={collapsed}
          />
        )}
        {setUp && (
          <Item
            to="/projects/$projectId/setup"
            params={params}
            icon={Settings2}
            label={messages.setUp}
            guide="nav-setup"
            collapsed={collapsed}
          />
        )}
        {pages.map((page) => {
          const { to, icon, label, "data-guide": guide } = PAGES[page];
          return (
            <Item
              key={page}
              to={to}
              params={params}
              search={page === "manifest" ? { step: "review" } : undefined}
              icon={icon}
              label={label}
              guide={guide}
              collapsed={collapsed}
            />
          );
        })}
      </ul>
    </section>
  );
}

/** The project of the page on screen, once it is known. */
function useCurrentProject(): Project | undefined {
  const { projectId } = useParams({ strict: false });
  const project = useQuery({ ...projectQuery(projectId ?? ""), enabled: !!projectId });
  return projectId ? project.data : undefined;
}

export function Rail({
  collapsed = false,
  onToggle,
  footer,
  offer = true,
}: {
  /** Shows the guide offer (one place at a time holds it: the rail, or the phone's top bar). */
  offer?: boolean;
  collapsed?: boolean;
  /** Folds or unfolds the rail; absent in the phone drawer, which is always unfolded. */
  onToggle?: () => void;
  /** Shown above the Help menu (the drawer's close button, for one). */
  footer?: ReactNode;
}) {
  const intl = useIntl();
  const { data: me } = useQuery(meQuery);
  const project = useCurrentProject();
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 px-2 py-3">
      <div className={cn("flex min-w-0 flex-col gap-0.5 px-1.5", collapsed && "items-center px-0")}>
        <Link
          to="/"
          aria-label={intl.formatMessage(messages.home)}
          className="self-start rounded-control outline-none focus-visible:focus-ring"
        >
          {collapsed ? <Logo size={20} /> : <Lockup size="sm" />}
        </Link>
        {!collapsed && <InstitutionName className="text-xs" />}
      </div>
      <nav
        aria-label={intl.formatMessage(messages.main)}
        className="-mx-2 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2"
      >
        <ul className="flex flex-col gap-0.5">
          <Item
            to="/"
            exact
            icon={FolderKanban}
            label={messages.projects}
            guide="nav-projects"
            collapsed={collapsed}
          />
          {me?.isSuperadmin && !me.passkeyRequired && (
            <Item
              to="/admin"
              icon={SlidersHorizontal}
              label={messages.console}
              guide="nav-console"
              collapsed={collapsed}
            />
          )}
        </ul>
        {project && <ProjectNav project={project} collapsed={collapsed} />}
      </nav>
      <div className="flex flex-col gap-1 border-t border-line pt-2">
        {offer && !collapsed && <GuideOffer stacked />}
        {footer}
        <HelpMenu collapsed={collapsed} />
        <AccountMenu rail collapsed={collapsed} />
        <div
          className={cn(
            "flex items-center justify-between gap-2 ps-2.5",
            collapsed && "justify-center ps-0",
          )}
        >
          {!collapsed && <DevelopedBy className="text-xs" />}
          {onToggle && (
            <IconButton
              icon={collapsed ? PanelLeftOpen : PanelLeftClose}
              label={intl.formatMessage(collapsed ? messages.expand : messages.collapse)}
              onPress={onToggle}
              className="rtl:-scale-x-100"
              data-guide="rail-toggle"
            />
          )}
        </div>
      </div>
    </div>
  );
}
