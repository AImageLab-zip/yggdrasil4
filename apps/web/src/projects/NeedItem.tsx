/**
 * One line of what waits for the member (`needs.ts`): on Home's "Needs you" box, across the
 * user's projects, and on a project's overview ("Needs attention"), for that project alone.
 */
import { Link } from "@tanstack/react-router";
import { buttonClasses, cn } from "@yggdrasil/ui";
import {
  Download,
  FilePen,
  ListTodo,
  type LucideIcon,
  Scale,
  Settings2,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { type Need, type NeedKind, weekAgo } from "./needs.ts";

const messages = defineMessages({
  needSetup: { id: "projects.need.setup", defaultMessage: "Not set up yet" },
  actionReview: { id: "projects.need.review", defaultMessage: "Review" },
  actionConfirm: { id: "projects.need.confirm", defaultMessage: "Confirm" },
  actionOpen: { id: "projects.need.open", defaultMessage: "Open" },
  actionReleases: { id: "projects.need.releases", defaultMessage: "Open releases" },
  actionContinue: { id: "projects.need.continue", defaultMessage: "Continue" },
});

const needKeys = defineMessage<{ count: number }>({
  id: "projects.need.confirmPeople",
  defaultMessage: "Confirm it's really them: {count, number} people",
});

const needKey = defineMessage<{ name: string }>({
  id: "projects.need.confirmPerson",
  defaultMessage: "Confirm it's really {name}",
});

const needJobs = defineMessage<{ count: number }>({
  id: "projects.need.jobs",
  defaultMessage: "{count, plural, one {# failed job} other {# failed jobs}} this week",
});

const needConsensus = defineMessage<{ count: number }>({
  id: "projects.need.consensus",
  defaultMessage:
    "{count, plural, one {# item ready for consensus} other {# items ready for consensus}}",
});

const needRelease = defineMessage<{ count: number }>({
  id: "projects.need.release",
  defaultMessage: "{count, plural, one {Release ready} other {# releases ready}}",
});

const needDrafts = defineMessage<{ count: number }>({
  id: "projects.need.drafts",
  defaultMessage: "{count, plural, one {# draft to finish} other {# drafts to finish}}",
});

const needQueue = defineMessage<{ count: number }>({
  id: "projects.need.queue",
  defaultMessage:
    "{count, plural, one {# item left in your queue} other {# items left in your queue}}",
});

const expiresOn = defineMessage<{ title: string; date: Date }>({
  id: "projects.need.expires",
  defaultMessage: "{title} · expires {date, date, medium}",
});

const expires = defineMessage<{ date: Date }>({
  id: "projects.need.expiresOnly",
  defaultMessage: "Expires {date, date, medium}",
});

const NEED_ICONS: Record<NeedKind, LucideIcon> = {
  keys: ShieldCheck,
  jobs: TriangleAlert,
  consensus: Scale,
  release: Download,
  drafts: FilePen,
  queue: ListTodo,
  setup: Settings2,
};

const linkClasses = `${buttonClasses("secondary")} hover:bg-subtle focus-visible:focus-ring`;

/**
 * The page a line's action opens, with its name: the failed jobs of the week, the waiting
 * consensus item or the first draft in annotation mode, the releases, the setup.
 */
function NeedAction({ need }: { need: Need }) {
  const projectId = need.project.id;
  switch (need.kind) {
    case "keys":
      return (
        <Link to="/projects/$projectId/people" params={{ projectId }} className={linkClasses}>
          <FormattedMessage {...messages.actionConfirm} />
        </Link>
      );
    case "jobs":
      return (
        <Link
          to="/projects/$projectId/processors"
          params={{ projectId }}
          search={{ view: "jobs", status: "failed", from: weekAgo().day }}
          className={linkClasses}
        >
          <FormattedMessage {...messages.actionReview} />
        </Link>
      );
    case "consensus":
      return (
        <Link
          to="/projects/$projectId/workspace"
          params={{ projectId }}
          search={{ mode: "annotate", ...(need.item && { item: need.item }) }}
          className={linkClasses}
        >
          <FormattedMessage {...messages.actionOpen} />
        </Link>
      );
    case "release":
      return (
        <Link to="/projects/$projectId/releases" params={{ projectId }} className={linkClasses}>
          <FormattedMessage {...messages.actionReleases} />
        </Link>
      );
    case "drafts":
      return (
        <Link
          to="/projects/$projectId/workspace"
          params={{ projectId }}
          search={{ mode: "annotate", ...(need.item && { item: need.item }) }}
          className={linkClasses}
        >
          <FormattedMessage {...messages.actionContinue} />
        </Link>
      );
    case "queue":
      return (
        <Link
          to="/projects/$projectId/workspace"
          params={{ projectId }}
          search={{ mode: "annotate" }}
          className={linkClasses}
        >
          <FormattedMessage {...messages.actionContinue} />
        </Link>
      );
    case "setup":
      return (
        <Link
          to="/projects/$projectId/setup"
          params={{ projectId }}
          className={linkClasses}
          data-guide="needs-setup-continue"
        >
          <FormattedMessage {...messages.actionContinue} />
        </Link>
      );
  }
}

/**
 * A line: an icon, what waits and how many, the project (left out with `inProject`, on the
 * project's own page) or a release's expiry, and the action.
 */
export function NeedItem({ need, inProject = false }: { need: Need; inProject?: boolean }) {
  const intl = useIntl();
  const Icon = NEED_ICONS[need.kind];
  const values = { count: need.count };
  const text = {
    keys: () =>
      need.name
        ? intl.formatMessage(needKey, { name: need.name })
        : intl.formatMessage(needKeys, values),
    jobs: () => intl.formatMessage(needJobs, values),
    consensus: () => intl.formatMessage(needConsensus, values),
    release: () => intl.formatMessage(needRelease, values),
    drafts: () => intl.formatMessage(needDrafts, values),
    queue: () => intl.formatMessage(needQueue, values),
    setup: () => intl.formatMessage(messages.needSetup),
  }[need.kind]();
  const date = need.kind === "release" && need.expires ? new Date(need.expires) : null;
  const detail = inProject
    ? date && intl.formatMessage(expires, { date })
    : date
      ? intl.formatMessage(expiresOn, { title: need.project.title, date })
      : need.project.title;
  return (
    <li
      className="flex items-center gap-3 border-b border-line py-2.5 last:border-0"
      data-guide={need.kind === "setup" ? "needs-setup" : `needs-${need.kind}`}
      data-project={need.project.id}
    >
      <Icon
        aria-hidden
        className={cn(
          "size-4 shrink-0",
          need.kind === "jobs" || need.kind === "keys" ? "text-warn-fg" : "text-fg-muted",
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="wrap-break-word text-sm font-medium">{text}</span>
        {detail && (
          <span className="wrap-break-word text-xs text-fg-muted" title={detail}>
            {detail}
          </span>
        )}
      </div>
      <NeedAction need={need} />
    </li>
  );
}
