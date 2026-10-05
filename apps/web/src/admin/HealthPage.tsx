import { useQuery } from "@tanstack/react-query";
import { Badge, Button } from "@yggdrasil/ui";
import { CircleAlert, CircleCheck, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { healthQuery } from "./data.ts";

const messages = defineMessages({
  heading: { id: "admin.health.heading", defaultMessage: "Instance health" },
  loading: { id: "admin.health.loading", defaultMessage: "Checking the services…" },
  refresh: { id: "admin.health.refresh", defaultMessage: "Check again" },
  ok: { id: "admin.health.ok", defaultMessage: "All checks pass" },
  degraded: { id: "admin.health.degraded", defaultMessage: "Degraded" },
  probeOk: { id: "admin.health.probeOk", defaultMessage: "OK" },
  probeFailed: { id: "admin.health.probeFailed", defaultMessage: "Unavailable" },
  noWorker: { id: "admin.health.noWorker", defaultMessage: "No live worker" },
  migrationsPending: { id: "admin.health.migrationsPending", defaultMessage: "Pending" },
  database: { id: "admin.health.database", defaultMessage: "Database" },
  storage: { id: "admin.health.storage", defaultMessage: "Object storage" },
  email: { id: "admin.health.email", defaultMessage: "Email (SMTP)" },
  queue: { id: "admin.health.queue", defaultMessage: "Job queue" },
  migrations: { id: "admin.health.migrations", defaultMessage: "Database migrations" },
  version: { id: "admin.health.version", defaultMessage: "Version" },
  due: { id: "admin.health.due", defaultMessage: "Due" },
  scheduled: { id: "admin.health.scheduled", defaultMessage: "Scheduled" },
  running: { id: "admin.health.running", defaultMessage: "Running" },
  oldestDue: { id: "admin.health.oldestDue", defaultMessage: "Oldest due" },
  failed24h: { id: "admin.health.failed24h", defaultMessage: "Failed, 24 h" },
  workers: { id: "admin.health.workers", defaultMessage: "Live workers" },
  sent24h: { id: "admin.health.sent24h", defaultMessage: "Sent, 24 h" },
  retried24h: { id: "admin.health.retried24h", defaultMessage: "Retried, 24 h" },
  current: { id: "admin.health.current", defaultMessage: "Database at" },
  heads: { id: "admin.health.heads", defaultMessage: "This version expects" },
  pending: { id: "admin.health.pending", defaultMessage: "Migrations" },
  upToDate: { id: "admin.health.upToDate", defaultMessage: "Up to date" },
  none: { id: "admin.health.none", defaultMessage: "None" },
  latency: { id: "admin.health.latency", defaultMessage: "Latency" },
});

const checkedAt = defineMessage<{ time: string }>({
  id: "admin.health.checkedAt",
  defaultMessage: "Checked {time}; refreshed every 30 seconds.",
});

const milliseconds = defineMessage<{ ms: number }>({
  id: "admin.health.ms",
  defaultMessage: "{ms, number, ::.#} ms",
});

const seconds = defineMessage<{ s: number }>({
  id: "admin.health.seconds",
  defaultMessage: "{s, number, ::.} s",
});

type HealthMessage = (typeof messages)[keyof typeof messages];

function StatusLabel({ ok, failure }: { ok: boolean; failure: HealthMessage }) {
  const intl = useIntl();
  return (
    <Badge tone={ok ? "ok" : "error"}>
      {ok ? <CircleCheck aria-hidden /> : <CircleAlert aria-hidden />}
      {intl.formatMessage(ok ? messages.probeOk : failure)}
    </Badge>
  );
}

function Card({
  title,
  ok,
  failure = messages.probeFailed,
  guide,
  children,
}: {
  title: string;
  ok?: boolean;
  failure?: HealthMessage;
  guide: string;
  children: ReactNode;
}) {
  return (
    <section
      className="flex flex-col gap-2 rounded-panel border border-line bg-surface p-3"
      data-guide={guide}
      data-ok={ok === undefined ? undefined : String(ok)}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {ok !== undefined && <StatusLabel ok={ok} failure={failure} />}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">{children}</dl>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-fg-muted">{label}</dt>
      <dd className="font-mono tabular-nums">{children}</dd>
    </>
  );
}

/** Database, storage, SMTP, the job queue, email delivery, the version and migrations. */
export function AdminHealthPage() {
  usePageGuide(TOURS["console.health"]);
  const intl = useIntl();
  const health = useQuery(healthQuery);
  const ms = (value: number | null | undefined) =>
    value === null || value === undefined ? "–" : intl.formatMessage(milliseconds, { ms: value });
  const data = health.data;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="admin-health">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="admin-health" className="text-lg font-semibold">
          <FormattedMessage {...messages.heading} />
        </h2>
        {data && (
          <Badge tone={data.status === "ok" ? "ok" : "error"} data-guide="console-health-status">
            {data.status === "ok" ? <CircleCheck aria-hidden /> : <CircleAlert aria-hidden />}
            <FormattedMessage {...(data.status === "ok" ? messages.ok : messages.degraded)} />
          </Badge>
        )}
        <Button
          variant="ghost"
          className="ms-auto"
          onPress={() => void health.refetch()}
          isPending={health.isFetching}
        >
          <RefreshCw aria-hidden />
          <FormattedMessage {...messages.refresh} />
        </Button>
      </div>
      {health.isPending && (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      )}
      {health.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, health.error)}
        </p>
      )}
      {data && (
        <>
          <p className="text-xs text-fg-muted">
            <FormattedMessage
              {...checkedAt}
              values={{ time: intl.formatTime(data.checkedAt, { timeStyle: "medium" }) }}
            />
          </p>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            <Card
              title={intl.formatMessage(messages.database)}
              ok={data.database.status === "ok"}
              guide="console-health-database"
            >
              <Fact label={intl.formatMessage(messages.latency)}>
                {ms(data.database.latencyMs)}
              </Fact>
            </Card>
            <Card
              title={intl.formatMessage(messages.storage)}
              ok={data.storage.status === "ok"}
              guide="console-health-storage"
            >
              <Fact label={intl.formatMessage(messages.latency)}>{ms(data.storage.latencyMs)}</Fact>
            </Card>
            <Card
              title={intl.formatMessage(messages.email)}
              ok={data.email.status === "ok"}
              guide="console-health-email"
            >
              <Fact label={intl.formatMessage(messages.latency)}>{ms(data.email.latencyMs)}</Fact>
              <Fact label={intl.formatMessage(messages.sent24h)}>
                {intl.formatNumber(data.email.sent24H)}
              </Fact>
              <Fact label={intl.formatMessage(messages.retried24h)}>
                {intl.formatNumber(data.email.retried24H)}
              </Fact>
              <Fact label={intl.formatMessage(messages.failed24h)}>
                {intl.formatNumber(data.email.failed24H)}
              </Fact>
            </Card>
            <Card
              title={intl.formatMessage(messages.queue)}
              ok={data.queue.status === "ok"}
              failure={messages.noWorker}
              guide="console-health-queue"
            >
              <Fact label={intl.formatMessage(messages.workers)}>
                {intl.formatNumber(data.queue.workers)}
              </Fact>
              <Fact label={intl.formatMessage(messages.due)}>
                {intl.formatNumber(data.queue.due)}
              </Fact>
              <Fact label={intl.formatMessage(messages.scheduled)}>
                {intl.formatNumber(data.queue.scheduled)}
              </Fact>
              <Fact label={intl.formatMessage(messages.running)}>
                {intl.formatNumber(data.queue.running)}
              </Fact>
              <Fact label={intl.formatMessage(messages.oldestDue)}>
                {data.queue.oldestDueSeconds === null
                  ? "–"
                  : intl.formatMessage(seconds, { s: data.queue.oldestDueSeconds })}
              </Fact>
              <Fact label={intl.formatMessage(messages.failed24h)}>
                {intl.formatNumber(data.queue.failed24H)}
              </Fact>
            </Card>
            <Card
              title={intl.formatMessage(messages.migrations)}
              ok={!data.migrations.pending}
              failure={messages.migrationsPending}
              guide="console-health-migrations"
            >
              <Fact label={intl.formatMessage(messages.current)}>
                {data.migrations.current.join(", ") || intl.formatMessage(messages.none)}
              </Fact>
              <Fact label={intl.formatMessage(messages.heads)}>
                {data.migrations.heads.join(", ")}
              </Fact>
              <Fact label={intl.formatMessage(messages.pending)}>
                {intl.formatMessage(
                  data.migrations.pending ? messages.migrationsPending : messages.upToDate,
                )}
              </Fact>
            </Card>
            <Card title={intl.formatMessage(messages.version)} guide="console-health-version">
              <Fact label={intl.formatMessage(messages.version)}>{data.version}</Fact>
            </Card>
          </div>
        </>
      )}
    </section>
  );
}
