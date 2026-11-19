import { Link } from "@tanstack/react-router";
import {
  Badge,
  buttonClasses,
  Cell,
  Column,
  Row,
  Table,
  TableBody,
  TableHeader,
} from "@yggdrasil/ui";
import { CalendarClock } from "lucide-react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type IntlShape,
  useIntl,
} from "react-intl";
import type { quietSlots } from "./activity.ts";
import { StatTile } from "./charts.tsx";
import type { Activity, OnlineUser } from "./data.ts";

const messages = defineMessages({
  online: { id: "admin.activity.online", defaultMessage: "Online now" },
  uploads: { id: "admin.activity.uploads", defaultMessage: "Uploads in progress" },
  exports: { id: "admin.activity.exports", defaultMessage: "Exports in progress" },
  jobs: { id: "admin.activity.jobs", defaultMessage: "Processor jobs" },
  sessions: { id: "admin.activity.sessions", defaultMessage: "Annotation sessions" },
  background: { id: "admin.activity.background", defaultMessage: "Background jobs" },
  name: { id: "admin.activity.name", defaultMessage: "Name" },
  lastSeen: { id: "admin.activity.lastSeen", defaultMessage: "Last seen" },
  demo: { id: "admin.activity.demo", defaultMessage: "Demo" },
  nobody: {
    id: "admin.activity.nobody",
    defaultMessage: "Nobody online in the last 15 minutes.",
  },
  quiet: { id: "admin.activity.quiet", defaultMessage: "Quietest times in the next 7 days" },
  scheduleThen: { id: "admin.activity.scheduleThen", defaultMessage: "Schedule then" },
  justNow: { id: "admin.activity.justNow", defaultMessage: "just now" },
});

const uploadsValue = defineMessage<{ uploads: string; uploaders: number }>({
  id: "admin.activity.uploadsValue",
  defaultMessage: "{uploads} ({uploaders, plural, one {# uploader} other {# uploaders}})",
});

const quietValue = defineMessage<{ when: string; average: string }>({
  id: "admin.activity.quietValue",
  defaultMessage: "{when}: {average} accounts on average",
});

function lastSeen(intl: IntlShape, at: string, now: number): string {
  const minutes = Math.round((now - Date.parse(at)) / 60_000);
  return minutes < 1
    ? intl.formatMessage(messages.justNow)
    : intl.formatRelativeTime(-minutes, "minute");
}

/** What a restart would interrupt now, and who is online: one row of figures. */
export function NowTiles({ data }: { data: Activity }) {
  const intl = useIntl();
  const n = (value: number) => intl.formatNumber(value);
  const work = data.inProgress;
  return (
    <div
      className="grid shrink-0 grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6"
      data-guide="console-activity-now"
    >
      <StatTile label={intl.formatMessage(messages.online)} value={n(data.online.length)} />
      <StatTile
        label={intl.formatMessage(messages.uploads)}
        value={
          work.uploads
            ? intl.formatMessage(uploadsValue, {
                uploads: n(work.uploads),
                uploaders: work.uploaders,
              })
            : n(0)
        }
      />
      <StatTile label={intl.formatMessage(messages.exports)} value={n(work.exports)} />
      <StatTile label={intl.formatMessage(messages.jobs)} value={n(work.processorJobs)} />
      <StatTile label={intl.formatMessage(messages.sessions)} value={n(work.annotationSessions)} />
      <StatTile label={intl.formatMessage(messages.background)} value={n(work.backgroundJobs)} />
    </div>
  );
}

/** Who was online in the last 15 minutes, newest first. */
export function OnlineTable({ users, now }: { users: readonly OnlineUser[]; now: number }) {
  const intl = useIntl();
  return (
    <Table aria-label={intl.formatMessage(messages.online)} data-guide="console-activity-online">
      <TableHeader className="sticky top-0 z-10 bg-surface">
        <Column isRowHeader>{intl.formatMessage(messages.name)}</Column>
        <Column>{intl.formatMessage(messages.lastSeen)}</Column>
      </TableHeader>
      <TableBody items={users} renderEmptyState={() => intl.formatMessage(messages.nobody)}>
        {(user) => (
          <Row id={user.userId}>
            <Cell textValue={user.displayName ?? user.email}>
              <div className="flex max-w-80 min-w-0 flex-col">
                <span className="flex min-w-0 items-center gap-1.5">
                  <Link
                    to="/admin/users/$userId"
                    params={{ userId: user.userId }}
                    className="truncate rounded-control font-medium underline-offset-2 outline-none hover:underline focus-visible:focus-ring"
                    title={user.email}
                  >
                    {user.displayName ?? user.email}
                  </Link>
                  {user.demo && (
                    <Badge tone="neutral">
                      <FormattedMessage {...messages.demo} />
                    </Badge>
                  )}
                </span>
                {user.displayName && (
                  <span className="truncate text-xs text-fg-muted">{user.email}</span>
                )}
              </div>
            </Cell>
            <Cell className="whitespace-nowrap">
              <time
                dateTime={user.lastSeenAt}
                title={intl.formatDate(user.lastSeenAt, {
                  dateStyle: "medium",
                  timeStyle: "medium",
                })}
              >
                {lastSeen(intl, user.lastSeenAt, now)}
              </time>
            </Cell>
          </Row>
        )}
      </TableBody>
    </Table>
  );
}

/** The quietest hours ahead, each a link that proposes it as a maintenance start. */
export function QuietTimes({ slots }: { slots: ReturnType<typeof quietSlots> }) {
  const intl = useIntl();
  return (
    <section aria-labelledby="admin-activity-quiet" className="flex flex-col gap-2">
      <h3 id="admin-activity-quiet" className="text-sm font-semibold">
        <FormattedMessage {...messages.quiet} />
      </h3>
      <ul className="flex flex-col gap-1" data-guide="console-activity-quiet">
        {slots.map((slot) => {
          const when = intl.formatDate(slot.start, {
            weekday: "long",
            day: "numeric",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
          });
          return (
            <li
              key={slot.start.getTime()}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control bg-subtle px-3 py-1 text-sm"
            >
              <span className="min-w-0 flex-1">
                {intl.formatMessage(quietValue, {
                  when,
                  average: intl.formatNumber(slot.average, { maximumFractionDigits: 1 }),
                })}
              </span>
              <Link
                to="/admin/status"
                search={{ at: slot.start.toISOString() }}
                className={`${buttonClasses("ghost")} focus-visible:focus-ring`}
              >
                <CalendarClock aria-hidden />
                <FormattedMessage {...messages.scheduleThen} />
                <span className="sr-only"> ({when})</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
