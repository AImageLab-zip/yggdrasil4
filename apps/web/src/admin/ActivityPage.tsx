import { useQuery } from "@tanstack/react-query";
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
import { useMemo } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type IntlShape,
  useIntl,
} from "react-intl";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { useNow } from "../shell/MaintenanceBanner.tsx";
import { quietSlots, weeklyPattern } from "./activity.ts";
import { StatTile } from "./charts.tsx";
import { type Activity, activityQuery, type OnlineUser } from "./data.ts";
import { WeeklyHeatmap } from "./WeeklyHeatmap.tsx";

const messages = defineMessages({
  heading: { id: "admin.activity.heading", defaultMessage: "Live users" },
  intro: {
    id: "admin.activity.intro",
    defaultMessage:
      "Who is online, the work a restart would interrupt, and when the instance is busy. Refreshed every 30 seconds.",
  },
  loading: { id: "admin.activity.loading", defaultMessage: "Loading activity…" },
  online: { id: "admin.activity.online", defaultMessage: "Online now" },
  uploads: { id: "admin.activity.uploads", defaultMessage: "Uploads in progress" },
  exports: { id: "admin.activity.exports", defaultMessage: "Exports in progress" },
  jobs: { id: "admin.activity.jobs", defaultMessage: "Processor jobs" },
  sessions: { id: "admin.activity.sessions", defaultMessage: "Annotation sessions" },
  background: { id: "admin.activity.background", defaultMessage: "Background jobs" },
  onlineHeading: { id: "admin.activity.onlineHeading", defaultMessage: "Online" },
  name: { id: "admin.activity.name", defaultMessage: "Name" },
  email: { id: "admin.activity.email", defaultMessage: "Email" },
  lastSeen: { id: "admin.activity.lastSeen", defaultMessage: "Last seen" },
  demo: { id: "admin.activity.demo", defaultMessage: "Demo" },
  nobody: {
    id: "admin.activity.nobody",
    defaultMessage: "Nobody has been online in the last 15 minutes.",
  },
  pattern: { id: "admin.activity.pattern", defaultMessage: "Weekly pattern" },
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

function Tiles({ data }: { data: Activity }) {
  const intl = useIntl();
  const n = (value: number) => intl.formatNumber(value);
  const work = data.inProgress;
  return (
    <div
      className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6"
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

function OnlineTable({ users, now }: { users: readonly OnlineUser[]; now: number }) {
  const intl = useIntl();
  return (
    <section aria-labelledby="admin-activity-online" className="flex flex-col gap-2">
      <h3 id="admin-activity-online" className="text-sm font-semibold">
        <FormattedMessage {...messages.onlineHeading} />
      </h3>
      <div className="overflow-x-auto">
        <Table
          aria-label={intl.formatMessage(messages.onlineHeading)}
          data-guide="console-activity-online"
        >
          <TableHeader>
            <Column isRowHeader>{intl.formatMessage(messages.name)}</Column>
            <Column>{intl.formatMessage(messages.email)}</Column>
            <Column>{intl.formatMessage(messages.lastSeen)}</Column>
          </TableHeader>
          <TableBody items={users} renderEmptyState={() => intl.formatMessage(messages.nobody)}>
            {(user) => (
              <Row id={user.userId}>
                <Cell textValue={user.displayName ?? user.email}>
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <Link
                      to="/admin/users/$userId"
                      params={{ userId: user.userId }}
                      className="rounded-control font-medium text-ash-700 underline-offset-2 outline-none hover:underline focus-visible:focus-ring"
                    >
                      {user.displayName ?? user.email}
                    </Link>
                    {user.demo && (
                      <Badge tone="neutral">
                        <FormattedMessage {...messages.demo} />
                      </Badge>
                    )}
                  </span>
                </Cell>
                <Cell className="break-all">{user.email}</Cell>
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
      </div>
    </section>
  );
}

function QuietTimes({ slots }: { slots: ReturnType<typeof quietSlots> }) {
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
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-panel border border-line bg-surface px-3 py-1.5 text-sm"
            >
              <span className="min-w-0 flex-1">
                {intl.formatMessage(quietValue, {
                  when,
                  average: intl.formatNumber(slot.average, { maximumFractionDigits: 1 }),
                })}
              </span>
              <Link
                to="/admin/maintenance"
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

/** Who is online, the work in progress and the weekly pattern, for choosing maintenance times. */
export function AdminActivityPage() {
  usePageGuide(TOURS["console.activity"]);
  const intl = useIntl();
  const activity = useQuery(activityQuery);
  const now = useNow(30_000);
  const data = activity.data;
  // The pattern is recomputed when the data changes, not on every clock tick.
  const pattern = useMemo(() => data && weeklyPattern(data.hours, new Date()), [data]);
  const slots = useMemo(() => pattern && quietSlots(pattern, new Date()), [pattern]);
  return (
    <section className="flex flex-col gap-4" aria-labelledby="admin-activity">
      <div className="flex flex-col gap-1">
        <h2 id="admin-activity" className="text-lg font-semibold">
          <FormattedMessage {...messages.heading} />
        </h2>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </div>
      {activity.isPending && (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      )}
      {activity.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, activity.error)}
        </p>
      )}
      {data && pattern && slots && (
        <>
          <Tiles data={data} />
          <OnlineTable users={data.online} now={now} />
          <WeeklyHeatmap
            title={intl.formatMessage(messages.pattern)}
            pattern={pattern}
            guide="console-activity-pattern"
          />
          <QuietTimes slots={slots} />
        </>
      )}
    </section>
  );
}
