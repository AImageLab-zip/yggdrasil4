import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  type BadgeTone,
  Button,
  Cell,
  Column,
  DateField,
  NumberField,
  Row,
  Table,
  TableBody,
  TableHeader,
  TextField,
} from "@yggdrasil/ui";
import { CalendarClock, CalendarX, CircleStop, Play } from "lucide-react";
import { type FormEvent, type ReactNode, useMemo, useState } from "react";
import { Form } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { errorMessage } from "../errors.ts";
import { formatWhen as formatWhenPhrase, useNow } from "../shell/MaintenanceBanner.tsx";
import { toasts } from "../toasts.ts";
import { quietSlots, weeklyPattern } from "./activity.ts";
import {
  type AdminMaintenanceWindow,
  activityQuery,
  adminMaintenanceQuery,
  cancelMaintenance,
  endMaintenance,
  type MaintenanceState,
  rescheduleMaintenance,
  scheduleMaintenance,
} from "./data.ts";
import { formatWhen } from "./format.ts";
import { fromLocalInput, roundedAhead, toLocalInput } from "./localTime.ts";
import { ActionDialog, Failure, Footer } from "./ProjectActions.tsx";

const MAX_DURATION = 240;

const messages = defineMessages({
  intro: {
    id: "admin.maintenance.intro",
    defaultMessage: "Users see a banner from 24 hours before the start.",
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
    defaultMessage: "Optional. Operators only.",
  },
  note: { id: "admin.maintenance.note", defaultMessage: "Note for users" },
  noteHelp: {
    id: "admin.maintenance.noteHelp",
    defaultMessage: "Optional. Shown in the banner.",
  },
  endNow: { id: "admin.maintenance.endNow", defaultMessage: "End now" },
  endTitle: { id: "admin.maintenance.endTitle", defaultMessage: "End maintenance now?" },
  endText: {
    id: "admin.maintenance.endText",
    defaultMessage: "The banner disappears for every user.",
  },
  ended: { id: "admin.maintenance.ended", defaultMessage: "Maintenance ended." },
  soonTitle: { id: "admin.maintenance.soonTitle", defaultMessage: "Schedule maintenance soon?" },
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
    defaultMessage: "The deploy closes the window when it ends.",
  },
  history: { id: "admin.maintenance.history", defaultMessage: "History" },
  noWindows: { id: "admin.maintenance.noWindows", defaultMessage: "No maintenance windows yet." },
  invalidStart: { id: "admin.maintenance.invalidStart", defaultMessage: "Enter a date and time." },
  pastStart: {
    id: "admin.maintenance.pastStart",
    defaultMessage: "The start is in the past. Use Start now to begin at once.",
  },
  overdue: { id: "admin.maintenance.overdue", defaultMessage: "Not started" },
  overdueNote: {
    id: "admin.maintenance.overdueNote",
    defaultMessage:
      "No deploy began it. Users see “Maintenance starting” until you end or cancel it; it expires 30 minutes after its expected end.",
  },
  quiet: { id: "admin.maintenance.quiet", defaultMessage: "Quiet times" },
});

const overdueSince = defineMessage<{ when: string }>({
  id: "admin.maintenance.overdueSince",
  defaultMessage: "was due {when}",
});

const quietChip = defineMessage<{ when: string; average: string }>({
  id: "admin.maintenance.quietChip",
  defaultMessage: "{when} ({average} online on average)",
});

const onlineNow = defineMessage<{ count: number }>({
  id: "admin.maintenance.onlineNow",
  defaultMessage:
    "{count, plural, =0 {Nobody is online now.} one {# person is online now.} other {# people are online now.}}",
});

const soonText = defineMessage<{ when: string }>({
  id: "admin.maintenance.soonText",
  defaultMessage: "It starts {when}. Users get little warning.",
});

const startNowText = defineMessage<{ when: string }>({
  id: "admin.maintenance.startNowText",
  defaultMessage: "Users were told {when}. They get no further warning.",
});

const ranMessage = defineMessage<{ began: string; ended: string }>({
  id: "admin.maintenance.ran",
  defaultMessage: "Began {began} · ended {ended}",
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
  missed: { id: "admin.maintenance.state.missed", defaultMessage: "Missed" },
}) satisfies Record<MaintenanceState, unknown>;

const stateTones: Record<MaintenanceState, BadgeTone> = {
  scheduled: "info",
  "in-progress": "warn",
  done: "ok",
  failed: "error",
  cancelled: "neutral",
  missed: "error",
};

function StateBadge({ state, overdue = false }: { state: MaintenanceState; overdue?: boolean }) {
  return overdue ? (
    <Badge tone="error" data-guide="console-maintenance-state" data-state="overdue">
      <FormattedMessage {...messages.overdue} />
    </Badge>
  ) : (
    <Badge tone={stateTones[state]} data-guide="console-maintenance-state">
      <FormattedMessage {...stateMessages[state]} />
    </Badge>
  );
}

/** A scheduled window whose start has passed: the deploy never began it. */
function isOverdue(window: AdminMaintenanceWindow, now: number): boolean {
  return window.state === "scheduled" && Date.parse(window.startsAt) < now - 60_000;
}

/** When a window starts, said once: relative while ahead, the date once due or begun. */
function startPhrase(
  intl: ReturnType<typeof useIntl>,
  window: AdminMaintenanceWindow,
  now: number,
): string {
  if (isOverdue(window, now)) {
    return intl.formatMessage(overdueSince, {
      when: formatWhenPhrase(intl, window.startsAt, new Date(window.startsAt)),
    });
  }
  return window.state === "scheduled"
    ? formatWhenPhrase(intl, window.startsAt, new Date(now))
    : formatWhen(intl, window.startsAt, "");
}

/** Starting within the hour: scheduling it asks first, with who is online. */
const SOON = 60 * 60_000;

/** "N people are online now", from the activity's list (capped by the server). */
function OnlineNow() {
  const intl = useIntl();
  const activity = useQuery(activityQuery);
  if (!activity.data) return null;
  return (
    <p className="text-sm font-medium" data-guide="console-maintenance-online">
      {intl.formatMessage(onlineNow, { count: activity.data.online.length })}
    </p>
  );
}

/** A window that has begun, or whose start has passed: End now applies. */
function isStarted(window: AdminMaintenanceWindow, now: number): boolean {
  return window.state === "in-progress" || Date.parse(window.startsAt) <= now;
}

/** A start more than a minute ago (the server allows a minute of clock skew). */
function isPast(at: Date): boolean {
  return at.getTime() < Date.now() - 60_000;
}

/**
 * The quietest hours of the coming week, at least a day ahead and at night when nothing tells
 * them apart, as buttons that fill the Start field.
 */
function QuietTimes({ onPick }: { onPick: (at: Date) => void }) {
  const intl = useIntl();
  const activity = useQuery(activityQuery);
  const data = activity.data;
  const slots = useMemo(
    () =>
      data &&
      quietSlots(weeklyPattern(data.hours, new Date()), new Date(), 3, 7, {
        leadHours: 24,
        preferNight: true,
      }),
    [data],
  );
  if (!slots?.length) return null;
  return (
    <div className="flex flex-col gap-1 2xl:col-span-2" data-guide="console-activity-quiet">
      <span className="text-xs text-fg-muted" id="admin-maintenance-quiet">
        <FormattedMessage {...messages.quiet} />
      </span>
      <ul className="flex flex-wrap gap-1.5" aria-labelledby="admin-maintenance-quiet">
        {slots.map((slot) => (
          <li key={slot.start.getTime()}>
            <Button variant="ghost" className="text-xs" onPress={() => onPick(slot.start)}>
              <CalendarClock aria-hidden />
              {intl.formatMessage(quietChip, {
                // date: own format (a quiet slot: its weekday matters)
                when: intl.formatDate(slot.start, {
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                }),
                average: intl.formatNumber(slot.average, { maximumFractionDigits: 1 }),
              })}
            </Button>
          </li>
        ))}
      </ul>
    </div>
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
      <OnlineNow />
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
  future = false,
}: {
  start: string;
  onStart: (value: string) => void;
  duration: number;
  onDuration: (value: number) => void;
  /** Refuse a start in the past (scheduling; moving a window keeps "past means now"). */
  future?: boolean;
}) {
  const intl = useIntl();
  return (
    <>
      <DateField
        granularity="minute"
        label={intl.formatMessage(messages.start)}
        value={start}
        onChange={onStart}
        isRequired
        validate={(value) => {
          const at = fromLocalInput(value);
          if (!at) return intl.formatMessage(messages.invalidStart);
          if (future && isPast(at)) return intl.formatMessage(messages.pastStart);
          return null;
        }}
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

function NoteField({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  const intl = useIntl();
  return (
    <TextField
      className={className}
      label={intl.formatMessage(messages.note)}
      description={intl.formatMessage(messages.noteHelp)}
      value={value}
      onChange={onChange}
      maxLength={280}
      data-guide="console-maintenance-note"
    />
  );
}

function SoonDialog({
  startsAt,
  confirm,
  isPending,
  error,
  close,
}: {
  startsAt: Date;
  confirm: () => void;
  isPending: boolean;
  error: unknown;
  close: () => void;
}) {
  const intl = useIntl();
  return (
    <ActionDialog
      title={intl.formatMessage(messages.soonTitle)}
      isOpen
      close={close}
      alert
      guide="console-maintenance-soon-dialog"
    >
      <p className="text-sm">
        {intl.formatMessage(soonText, {
          when: formatWhenPhrase(intl, startsAt.toISOString(), new Date()),
        })}
      </p>
      <OnlineNow />
      <Failure error={error} />
      <Footer close={close}>
        <Button variant="danger" onPress={confirm} isPending={isPending}>
          <CalendarClock aria-hidden />
          <FormattedMessage {...messages.schedule} />
        </Button>
      </Footer>
    </ActionDialog>
  );
}

function ChangeDialog({ window, close }: { window: AdminMaintenanceWindow; close: () => void }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [start, setStart] = useState(() => toLocalInput(new Date(window.startsAt)));
  const [duration, setDuration] = useState(window.durationMinutes);
  const [note, setNote] = useState(window.note);
  const change = useMutation({
    mutationFn: (startsAt: Date) =>
      rescheduleMaintenance(queryClient, window.id, {
        startsAt: startsAt.toISOString(),
        durationMinutes: duration,
        note: note.trim(),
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
        <NoteField value={note} onChange={setNote} />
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

function EndDialog({ window, close }: { window: AdminMaintenanceWindow; close: () => void }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const toast = useToast();
  const end = useMutation({
    mutationFn: () => endMaintenance(queryClient, window.id),
    onSuccess: () => {
      toast(messages.ended);
      close();
    },
  });
  return (
    <ActionDialog
      title={intl.formatMessage(messages.endTitle)}
      isOpen
      close={close}
      guide="console-maintenance-end-dialog"
    >
      <p className="text-sm">
        <FormattedMessage {...messages.endText} />
      </p>
      <Failure error={end.error} />
      <Footer close={close}>
        <Button variant="primary" onPress={() => end.mutate()} isPending={end.isPending}>
          <CircleStop aria-hidden />
          <FormattedMessage {...messages.endNow} />
        </Button>
      </Footer>
    </ActionDialog>
  );
}

function OpenWindow({ window }: { window: AdminMaintenanceWindow }) {
  const intl = useIntl();
  const now = useNow(30_000);
  const [open, setOpen] = useState<"start" | "change" | "cancel" | "end" | null>(null);
  const close = () => setOpen(null);
  const scheduled = window.state === "scheduled";
  const overdue = isOverdue(window, now);
  const started = isStarted(window, now);
  return (
    <section
      aria-labelledby="admin-maintenance-open"
      className="flex flex-col gap-3 rounded-control bg-subtle p-3"
      data-guide="console-maintenance-open"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="admin-maintenance-open" className="text-sm font-semibold">
          <FormattedMessage {...messages.openHeading} />
        </h3>
        <StateBadge state={window.state} overdue={overdue} />
      </div>
      {overdue && (
        <p className="text-sm text-error-fg" data-guide="console-maintenance-overdue">
          <FormattedMessage {...messages.overdueNote} />
        </p>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <Fact label={intl.formatMessage(messages.start)}>
          <span title={formatWhen(intl, window.startsAt, "")}>
            {startPhrase(intl, window, now)}
          </span>
        </Fact>
        <Fact label={intl.formatMessage(messages.duration)}>
          {intl.formatMessage(durationValue, { minutes: window.durationMinutes })}
        </Fact>
        <Fact label={intl.formatMessage(messages.reason)}>
          {window.reason || (
            <span className="text-fg-muted">{intl.formatMessage(messages.none)}</span>
          )}
        </Fact>
        {window.note && <Fact label={intl.formatMessage(messages.note)}>{window.note}</Fact>}
        <Fact label={intl.formatMessage(messages.by)}>
          {window.createdByEmail ?? intl.formatMessage(messages.deploy)}
        </Fact>
      </dl>
      {scheduled ? (
        <div className="flex flex-wrap gap-2" data-guide="console-maintenance-actions">
          {started ? (
            <Button onPress={() => setOpen("end")} data-guide="console-maintenance-end">
              <CircleStop aria-hidden />
              <FormattedMessage {...messages.endNow} />
            </Button>
          ) : (
            <Button onPress={() => setOpen("start")}>
              <Play aria-hidden />
              <FormattedMessage {...messages.startNow} />
            </Button>
          )}
          <Button onPress={() => setOpen("change")}>
            <CalendarClock aria-hidden />
            <FormattedMessage {...messages.change} />
          </Button>
          <Button onPress={() => setOpen("cancel")}>
            <CalendarX aria-hidden />
            <FormattedMessage {...messages.cancelWindow} />
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button onPress={() => setOpen("end")} data-guide="console-maintenance-end">
            <CircleStop aria-hidden />
            <FormattedMessage {...messages.endNow} />
          </Button>
          <p className="text-sm text-fg-muted">
            <FormattedMessage {...messages.inProgressNote} />
          </p>
        </div>
      )}
      {open === "end" && <EndDialog window={window} close={close} />}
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
  const [note, setNote] = useState("");
  const [soon, setSoon] = useState<Date | null>(null);
  const schedule = useMutation({
    mutationFn: (startsAt: Date) =>
      scheduleMaintenance(queryClient, {
        startsAt: startsAt.toISOString(),
        durationMinutes: duration,
        reason: reason.trim(),
        note: note.trim(),
      }),
    onSuccess: () => {
      setSoon(null);
      toast(messages.scheduled);
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const startsAt = fromLocalInput(start);
    if (!startsAt || isPast(startsAt) || duration < 1) return;
    // A window within the hour gives users little warning: ask first.
    if (startsAt.getTime() - Date.now() < SOON) setSoon(startsAt);
    else schedule.mutate(startsAt);
  };
  return (
    <section
      aria-labelledby="admin-maintenance-schedule"
      className="flex flex-col gap-3 rounded-control bg-subtle p-3"
      data-guide="console-maintenance-schedule"
    >
      <h3 id="admin-maintenance-schedule" className="text-sm font-semibold">
        <FormattedMessage {...messages.scheduleHeading} />
      </h3>
      <Form onSubmit={onSubmit} className="grid gap-3 2xl:grid-cols-[minmax(0,1fr)_9rem]">
        <WhenFields
          start={start}
          onStart={setStart}
          duration={duration}
          onDuration={setDuration}
          future
        />
        <QuietTimes onPick={(at) => setStart(toLocalInput(at))} />
        <TextField
          className="2xl:col-span-2"
          label={intl.formatMessage(messages.reason)}
          description={intl.formatMessage(messages.reasonHelp)}
          value={reason}
          onChange={setReason}
          maxLength={500}
        />
        <NoteField className="2xl:col-span-2" value={note} onChange={setNote} />
        <div className="2xl:col-span-2">
          <Failure error={soon ? null : schedule.error} />
        </div>
        <Button
          type="submit"
          variant="primary"
          className="justify-self-start"
          isPending={schedule.isPending}
        >
          <CalendarClock aria-hidden />
          <FormattedMessage {...messages.schedule} />
        </Button>
      </Form>
      {soon && (
        <SoonDialog
          startsAt={soon}
          confirm={() => schedule.mutate(soon)}
          isPending={schedule.isPending}
          error={schedule.error}
          close={() => setSoon(null)}
        />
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
          </TableHeader>
          <TableBody
            items={windows}
            renderEmptyState={() => intl.formatMessage(messages.noWindows)}
          >
            {(window) => (
              <Row id={window.id}>
                <Cell textValue={formatWhen(intl, window.startsAt, never)}>
                  <div className="flex min-w-40 flex-col">
                    <span className="whitespace-nowrap">
                      {formatWhen(intl, window.startsAt, never)}
                    </span>
                    {window.reason && (
                      <span className="line-clamp-1 text-xs text-fg-muted" title={window.reason}>
                        {window.reason}
                      </span>
                    )}
                    <span className="truncate text-xs text-fg-muted">
                      {intl.formatMessage(messages.by)}
                      {": "}
                      {window.createdByEmail ?? intl.formatMessage(messages.deploy)}
                    </span>
                    {(window.beganAt || window.endedAt) && (
                      <span className="text-xs whitespace-nowrap text-fg-muted">
                        {intl.formatMessage(ranMessage, {
                          began: formatWhen(intl, window.beganAt, never),
                          ended: formatWhen(intl, window.endedAt, never),
                        })}
                      </span>
                    )}
                  </div>
                </Cell>
                <Cell className="text-end whitespace-nowrap tabular-nums">
                  {intl.formatMessage(durationValue, { minutes: window.durationMinutes })}
                </Cell>
                <Cell>
                  <StateBadge state={window.state} />
                </Cell>
              </Row>
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}

/**
 * Maintenance windows for the Status page: the open one and its actions, or a form to schedule
 * one (at `at` when the quiet times proposed it); the history below.
 */
export function MaintenancePanel({ at }: { at: string | undefined }) {
  const intl = useIntl();
  const maintenance = useQuery(adminMaintenanceQuery);
  const data = maintenance.data;
  return (
    <div className="flex flex-col gap-3 p-3">
      <p className="text-xs text-fg-muted">
        <FormattedMessage {...messages.intro} />
      </p>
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
      {data && <History windows={data.windows} />}
    </div>
  );
}

/** The open window in one line, for the Overview; `null` while none is scheduled. */
export function OpenWindowLine({ window }: { window: AdminMaintenanceWindow }) {
  const intl = useIntl();
  const now = useNow(30_000);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <StateBadge state={window.state} overdue={isOverdue(window, now)} />
      <span>
        <span title={formatWhen(intl, window.startsAt, "")}>{startPhrase(intl, window, now)}</span>
        <span className="text-fg-muted">
          {" · "}
          {intl.formatMessage(durationValue, { minutes: window.durationMinutes })}
        </span>
      </span>
    </span>
  );
}
