import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import {
  Badge,
  type BadgeTone,
  Button,
  buttonClasses,
  Cell,
  Column,
  NumberField,
  Row,
  Table,
  TableBody,
  TableHeader,
  TextField,
} from "@yggdrasil/ui";
import { CalendarClock, CalendarX, Play, Radio } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { Form } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { formatWhen as formatWhenPhrase, useNow } from "../shell/MaintenanceBanner.tsx";
import { toasts } from "../toasts.ts";
import { StatTile } from "./charts.tsx";
import {
  type AdminMaintenanceWindow,
  activityQuery,
  adminMaintenanceQuery,
  cancelMaintenance,
  type MaintenanceState,
  rescheduleMaintenance,
  scheduleMaintenance,
} from "./data.ts";
import { formatWhen } from "./format.ts";
import { fromLocalInput, roundedAhead, toLocalInput } from "./localTime.ts";
import { ActionDialog, Failure, Footer } from "./ProjectActions.tsx";

const MAX_DURATION = 240;

const messages = defineMessages({
  heading: { id: "admin.maintenance.heading", defaultMessage: "Maintenance" },
  intro: {
    id: "admin.maintenance.intro",
    defaultMessage:
      "Every user sees a banner from the moment a window is scheduled. Deploys schedule their own windows.",
  },
  loading: { id: "admin.maintenance.loading", defaultMessage: "Loading maintenance windows…" },
  openHeading: { id: "admin.maintenance.openHeading", defaultMessage: "Open window" },
  scheduleHeading: {
    id: "admin.maintenance.scheduleHeading",
    defaultMessage: "Schedule maintenance",
  },
  start: { id: "admin.maintenance.start", defaultMessage: "Start" },
  duration: { id: "admin.maintenance.duration", defaultMessage: "Duration" },
  state: { id: "admin.maintenance.state", defaultMessage: "State" },
  reason: { id: "admin.maintenance.reason", defaultMessage: "Reason" },
  reasonHelp: {
    id: "admin.maintenance.reasonHelp",
    defaultMessage: "Optional, for operators. Users never see it.",
  },
  by: { id: "admin.maintenance.by", defaultMessage: "Scheduled by" },
  deploy: { id: "admin.maintenance.deploy", defaultMessage: "Deploy" },
  none: { id: "admin.maintenance.none", defaultMessage: "None" },
  minutes: { id: "admin.maintenance.minutes", defaultMessage: "min" },
  schedule: { id: "admin.maintenance.schedule", defaultMessage: "Schedule" },
  scheduled: { id: "admin.maintenance.scheduledToast", defaultMessage: "Maintenance scheduled." },
  startNow: { id: "admin.maintenance.startNow", defaultMessage: "Start now" },
  startNowTitle: {
    id: "admin.maintenance.startNowTitle",
    defaultMessage: "Start maintenance now?",
  },
  started: { id: "admin.maintenance.started", defaultMessage: "Maintenance starts now." },
  change: { id: "admin.maintenance.change", defaultMessage: "Change" },
  changeTitle: { id: "admin.maintenance.changeTitle", defaultMessage: "Change maintenance window" },
  changeConfirm: { id: "admin.maintenance.changeConfirm", defaultMessage: "Apply" },
  changed: { id: "admin.maintenance.changed", defaultMessage: "Maintenance window changed." },
  cancelWindow: { id: "admin.maintenance.cancelWindow", defaultMessage: "Cancel window" },
  cancelTitle: { id: "admin.maintenance.cancelTitle", defaultMessage: "Cancel this window?" },
  cancelText: {
    id: "admin.maintenance.cancelText",
    defaultMessage: "The banner disappears for every user.",
  },
  keep: { id: "admin.maintenance.keep", defaultMessage: "Keep window" },
  cancelled: { id: "admin.maintenance.cancelledToast", defaultMessage: "Maintenance cancelled." },
  inProgressNote: {
    id: "admin.maintenance.inProgressNote",
    defaultMessage: "The deploy marks the window done or failed when it ends.",
  },
  rightNow: { id: "admin.maintenance.rightNow", defaultMessage: "Right now" },
  online: { id: "admin.maintenance.online", defaultMessage: "Online" },
  uploads: { id: "admin.maintenance.uploads", defaultMessage: "Uploads" },
  exports: { id: "admin.maintenance.exports", defaultMessage: "Exports" },
  jobs: { id: "admin.maintenance.jobs", defaultMessage: "Processor jobs" },
  sessions: { id: "admin.maintenance.sessions", defaultMessage: "Annotation sessions" },
  liveUsers: { id: "admin.maintenance.liveUsers", defaultMessage: "Live users" },
  history: { id: "admin.maintenance.history", defaultMessage: "History" },
  began: { id: "admin.maintenance.began", defaultMessage: "Began" },
  ended: { id: "admin.maintenance.ended", defaultMessage: "Ended" },
  noWindows: { id: "admin.maintenance.noWindows", defaultMessage: "No maintenance windows yet." },
  invalidStart: { id: "admin.maintenance.invalidStart", defaultMessage: "Enter a date and time." },
});

const startNowText = defineMessage<{ when: string }>({
  id: "admin.maintenance.startNowText",
  defaultMessage:
    "Users have been told maintenance starts {when}. Starting now gives them no further warning.",
});

const durationValue = defineMessage<{ minutes: number }>({
  id: "admin.maintenance.durationValue",
  defaultMessage: "{minutes, plural, one {# minute} other {# minutes}}",
});

export const stateMessages = defineMessages({
  scheduled: { id: "admin.maintenance.state.scheduled", defaultMessage: "Scheduled" },
  "in-progress": { id: "admin.maintenance.state.inProgress", defaultMessage: "In progress" },
  done: { id: "admin.maintenance.state.done", defaultMessage: "Done" },
  failed: { id: "admin.maintenance.state.failed", defaultMessage: "Failed" },
  cancelled: { id: "admin.maintenance.state.cancelled", defaultMessage: "Cancelled" },
}) satisfies Record<MaintenanceState, unknown>;

const stateTones: Record<MaintenanceState, BadgeTone> = {
  scheduled: "info",
  "in-progress": "warn",
  done: "ok",
  failed: "error",
  cancelled: "neutral",
};

function StateBadge({ state }: { state: MaintenanceState }) {
  return (
    <Badge tone={stateTones[state]} data-guide="console-maintenance-state">
      <FormattedMessage {...stateMessages[state]} />
    </Badge>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

function useToast() {
  const intl = useIntl();
  return (message: (typeof messages)[keyof typeof messages]) =>
    toasts.add({ title: intl.formatMessage(message), tone: "ok" }, { timeout: 5000 });
}

function StartNowDialog({ window, close }: { window: AdminMaintenanceWindow; close: () => void }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const toast = useToast();
  const start = useMutation({
    mutationFn: () =>
      rescheduleMaintenance(queryClient, window.id, { startsAt: new Date().toISOString() }),
    onSuccess: () => {
      toast(messages.started);
      close();
    },
  });
  return (
    <ActionDialog
      title={intl.formatMessage(messages.startNowTitle)}
      isOpen
      close={close}
      alert
      guide="console-maintenance-start-dialog"
    >
      <p className="text-sm">
        <FormattedMessage
          {...startNowText}
          values={{ when: formatWhenPhrase(intl, window.startsAt, new Date()) }}
        />
      </p>
      <Failure error={start.error} />
      <Footer close={close}>
        <Button variant="danger" onPress={() => start.mutate()} isPending={start.isPending}>
          <Play aria-hidden />
          <FormattedMessage {...messages.startNow} />
        </Button>
      </Footer>
    </ActionDialog>
  );
}

/** Start date-time and duration fields, shared by scheduling and changing a window. */
function WhenFields({
  start,
  onStart,
  duration,
  onDuration,
}: {
  start: string;
  onStart: (value: string) => void;
  duration: number;
  onDuration: (value: number) => void;
}) {
  const intl = useIntl();
  return (
    <>
      <TextField
        type="datetime-local"
        label={intl.formatMessage(messages.start)}
        value={start}
        onChange={onStart}
        isRequired
        validate={(value) =>
          fromLocalInput(value) ? null : intl.formatMessage(messages.invalidStart)
        }
        data-guide="console-maintenance-start"
      />
      <NumberField
        label={intl.formatMessage(messages.duration)}
        unit={intl.formatMessage(messages.minutes)}
        value={duration}
        onChange={onDuration}
        minValue={1}
        maxValue={MAX_DURATION}
        step={1}
        isRequired
        data-guide="console-maintenance-duration"
      />
    </>
  );
}

function ChangeDialog({ window, close }: { window: AdminMaintenanceWindow; close: () => void }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [start, setStart] = useState(() => toLocalInput(new Date(window.startsAt)));
  const [duration, setDuration] = useState(window.durationMinutes);
  const change = useMutation({
    mutationFn: (startsAt: Date) =>
      rescheduleMaintenance(queryClient, window.id, {
        startsAt: startsAt.toISOString(),
        durationMinutes: duration,
      }),
    onSuccess: () => {
      toast(messages.changed);
      close();
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const at = fromLocalInput(start);
    if (at && duration >= 1) change.mutate(at);
  };
  return (
    <ActionDialog
      title={intl.formatMessage(messages.changeTitle)}
      isOpen
      close={close}
      guide="console-maintenance-change-dialog"
    >
      <Form onSubmit={onSubmit} className="flex flex-col gap-3">
        <WhenFields start={start} onStart={setStart} duration={duration} onDuration={setDuration} />
        <Failure error={change.error} />
        <Footer close={close}>
          <Button type="submit" variant="primary" isPending={change.isPending}>
            <FormattedMessage {...messages.changeConfirm} />
          </Button>
        </Footer>
      </Form>
    </ActionDialog>
  );
}

function CancelDialog({ window, close }: { window: AdminMaintenanceWindow; close: () => void }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const toast = useToast();
  const cancel = useMutation({
    mutationFn: () => cancelMaintenance(queryClient, window.id),
    onSuccess: () => {
      toast(messages.cancelled);
      close();
    },
  });
  return (
    <ActionDialog
      title={intl.formatMessage(messages.cancelTitle)}
      isOpen
      close={close}
      guide="console-maintenance-cancel-dialog"
    >
      <p className="text-sm">
        <FormattedMessage {...messages.cancelText} />
      </p>
      <Failure error={cancel.error} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onPress={close}>
          <FormattedMessage {...messages.keep} />
        </Button>
        <Button variant="danger" onPress={() => cancel.mutate()} isPending={cancel.isPending}>
          <FormattedMessage {...messages.cancelWindow} />
        </Button>
      </div>
    </ActionDialog>
  );
}

function OpenWindow({ window }: { window: AdminMaintenanceWindow }) {
  const intl = useIntl();
  const now = useNow(30_000);
  const [open, setOpen] = useState<"start" | "change" | "cancel" | null>(null);
  const close = () => setOpen(null);
  const scheduled = window.state === "scheduled";
  return (
    <section
      aria-labelledby="admin-maintenance-open"
      className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-3"
      data-guide="console-maintenance-open"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="admin-maintenance-open" className="text-sm font-semibold">
          <FormattedMessage {...messages.openHeading} />
        </h3>
        <StateBadge state={window.state} />
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <Fact label={intl.formatMessage(messages.start)}>
          {formatWhen(intl, window.startsAt, "")}
          {scheduled && (
            <span className="text-fg-muted">
              {" · "}
              {formatWhenPhrase(intl, window.startsAt, new Date(now))}
            </span>
          )}
        </Fact>
        <Fact label={intl.formatMessage(messages.duration)}>
          {intl.formatMessage(durationValue, { minutes: window.durationMinutes })}
        </Fact>
        <Fact label={intl.formatMessage(messages.reason)}>
          {window.reason || (
            <span className="text-fg-muted">{intl.formatMessage(messages.none)}</span>
          )}
        </Fact>
        <Fact label={intl.formatMessage(messages.by)}>
          {window.createdByEmail ?? intl.formatMessage(messages.deploy)}
        </Fact>
      </dl>
      {scheduled ? (
        <div className="flex flex-wrap gap-2" data-guide="console-maintenance-actions">
          <Button onPress={() => setOpen("start")}>
            <Play aria-hidden />
            <FormattedMessage {...messages.startNow} />
          </Button>
          <Button onPress={() => setOpen("change")}>
            <CalendarClock aria-hidden />
            <FormattedMessage {...messages.change} />
          </Button>
          <Button variant="danger" onPress={() => setOpen("cancel")}>
            <CalendarX aria-hidden />
            <FormattedMessage {...messages.cancelWindow} />
          </Button>
        </div>
      ) : (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.inProgressNote} />
        </p>
      )}
      {open === "start" && <StartNowDialog window={window} close={close} />}
      {open === "change" && <ChangeDialog window={window} close={close} />}
      {open === "cancel" && <CancelDialog window={window} close={close} />}
    </section>
  );
}

function ScheduleForm({ at }: { at: string | undefined }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [start, setStart] = useState(() =>
    toLocalInput(at ? new Date(at) : roundedAhead(new Date(), 30)),
  );
  const [duration, setDuration] = useState(10);
  const [reason, setReason] = useState("");
  const schedule = useMutation({
    mutationFn: (startsAt: Date) =>
      scheduleMaintenance(queryClient, {
        startsAt: startsAt.toISOString(),
        durationMinutes: duration,
        reason: reason.trim(),
      }),
    onSuccess: () => toast(messages.scheduled),
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const startsAt = fromLocalInput(start);
    if (startsAt && duration >= 1) schedule.mutate(startsAt);
  };
  return (
    <section
      aria-labelledby="admin-maintenance-schedule"
      className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-3"
      data-guide="console-maintenance-schedule"
    >
      <h3 id="admin-maintenance-schedule" className="text-sm font-semibold">
        <FormattedMessage {...messages.scheduleHeading} />
      </h3>
      <Form onSubmit={onSubmit} className="flex max-w-md flex-col gap-3">
        <WhenFields start={start} onStart={setStart} duration={duration} onDuration={setDuration} />
        <TextField
          label={intl.formatMessage(messages.reason)}
          description={intl.formatMessage(messages.reasonHelp)}
          value={reason}
          onChange={setReason}
          maxLength={500}
        />
        <Failure error={schedule.error} />
        <Button
          type="submit"
          variant="primary"
          className="self-start"
          isPending={schedule.isPending}
        >
          <CalendarClock aria-hidden />
          <FormattedMessage {...messages.schedule} />
        </Button>
      </Form>
    </section>
  );
}

/** What a restart would interrupt now, so starting now is an informed choice. */
function RightNow() {
  const intl = useIntl();
  const activity = useQuery({ ...activityQuery, refetchInterval: 15_000 });
  const data = activity.data;
  const count = (value: number) => intl.formatNumber(value);
  return (
    <section
      aria-labelledby="admin-maintenance-now"
      className="flex flex-col gap-2"
      data-guide="console-maintenance-now"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="admin-maintenance-now" className="text-sm font-semibold">
          <FormattedMessage {...messages.rightNow} />
        </h3>
        <Link
          to="/admin/activity"
          className={`${buttonClasses("ghost")} ms-auto focus-visible:focus-ring`}
          data-guide="console-maintenance-live"
        >
          <Radio aria-hidden />
          <FormattedMessage {...messages.liveUsers} />
        </Link>
      </div>
      {activity.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, activity.error)}
        </p>
      )}
      {data && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          <StatTile label={intl.formatMessage(messages.online)} value={count(data.online.length)} />
          <StatTile
            label={intl.formatMessage(messages.uploads)}
            value={count(data.inProgress.uploads)}
          />
          <StatTile
            label={intl.formatMessage(messages.exports)}
            value={count(data.inProgress.exports)}
          />
          <StatTile
            label={intl.formatMessage(messages.jobs)}
            value={count(data.inProgress.processorJobs)}
          />
          <StatTile
            label={intl.formatMessage(messages.sessions)}
            value={count(data.inProgress.annotationSessions)}
          />
        </div>
      )}
    </section>
  );
}

function History({ windows }: { windows: readonly AdminMaintenanceWindow[] }) {
  const intl = useIntl();
  const never = "–";
  return (
    <section aria-labelledby="admin-maintenance-history" className="flex flex-col gap-2">
      <h3 id="admin-maintenance-history" className="text-sm font-semibold">
        <FormattedMessage {...messages.history} />
      </h3>
      <div className="overflow-x-auto">
        <Table
          aria-label={intl.formatMessage(messages.history)}
          data-guide="console-maintenance-history"
        >
          <TableHeader>
            <Column isRowHeader>{intl.formatMessage(messages.start)}</Column>
            <Column className="text-end">{intl.formatMessage(messages.duration)}</Column>
            <Column>{intl.formatMessage(messages.state)}</Column>
            <Column>{intl.formatMessage(messages.reason)}</Column>
            <Column>{intl.formatMessage(messages.began)}</Column>
            <Column>{intl.formatMessage(messages.ended)}</Column>
            <Column>{intl.formatMessage(messages.by)}</Column>
          </TableHeader>
          <TableBody
            items={windows}
            renderEmptyState={() => intl.formatMessage(messages.noWindows)}
          >
            {(window) => (
              <Row id={window.id}>
                <Cell className="whitespace-nowrap">
                  {formatWhen(intl, window.startsAt, never)}
                </Cell>
                <Cell className="text-end whitespace-nowrap tabular-nums">
                  {intl.formatMessage(durationValue, { minutes: window.durationMinutes })}
                </Cell>
                <Cell>
                  <StateBadge state={window.state} />
                </Cell>
                <Cell className="max-w-64 truncate" textValue={window.reason}>
                  <span title={window.reason}>{window.reason || never}</span>
                </Cell>
                <Cell className="whitespace-nowrap">{formatWhen(intl, window.beganAt, never)}</Cell>
                <Cell className="whitespace-nowrap">{formatWhen(intl, window.endedAt, never)}</Cell>
                <Cell className="whitespace-nowrap">
                  {window.createdByEmail ?? intl.formatMessage(messages.deploy)}
                </Cell>
              </Row>
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}

/** Maintenance windows: the open one and its actions, or a form to schedule one; the history. */
export function AdminMaintenancePage() {
  usePageGuide(TOURS["console.maintenance"]);
  const intl = useIntl();
  const { at } = useSearch({ from: "/app/admin/maintenance" });
  const maintenance = useQuery(adminMaintenanceQuery);
  const data = maintenance.data;
  return (
    <section className="flex flex-col gap-4" aria-labelledby="admin-maintenance">
      <div className="flex flex-col gap-1">
        <h2 id="admin-maintenance" className="text-lg font-semibold">
          <FormattedMessage {...messages.heading} />
        </h2>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </div>
      {maintenance.isPending && (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      )}
      {maintenance.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, maintenance.error)}
        </p>
      )}
      {data &&
        (data.open ? (
          <OpenWindow key={data.open.id} window={data.open} />
        ) : (
          <ScheduleForm key={at ?? ""} at={at} />
        ))}
      <RightNow />
      {data && <History windows={data.windows} />}
    </section>
  );
}
