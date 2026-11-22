import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, cn, IconButton } from "@yggdrasil/ui";
import { RefreshCw, Wrench, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  defineMessage,
  defineMessages,
  FormattedMessage,
  type IntlShape,
  useIntl,
} from "react-intl";
import type { Me } from "../api/client.ts";
import { meQuery } from "../auth/session.ts";
import {
  type Banner,
  bannerState,
  dismiss,
  dismissForAccount,
  isOutage,
  maintenanceQuery,
  readDismissed,
  whenKind,
} from "./maintenance.ts";

const messages = defineMessages({
  starting: {
    id: "maintenance.banner.starting",
    defaultMessage: "Maintenance starting. Your work is kept.",
  },
  inProgress: {
    id: "maintenance.banner.inProgress",
    defaultMessage: "Maintenance in progress. Your work syncs when back.",
  },
  newVersion: {
    id: "maintenance.banner.newVersion",
    defaultMessage: "A new version is available.",
  },
  reload: { id: "maintenance.banner.reload", defaultMessage: "Reload" },
  dismiss: { id: "maintenance.banner.dismiss", defaultMessage: "Dismiss" },
});

const scheduledMessage = defineMessage<{ when: string; duration: number }>({
  id: "maintenance.banner.scheduled",
  defaultMessage:
    "Maintenance {when}, ~{duration, plural, one {# minute} other {# minutes}}. Your work is kept.",
});

const inMinutes = defineMessage<{ relative: string; time: string }>({
  id: "maintenance.when.minutes",
  defaultMessage: "{relative} ({time})",
});

const dayAt = defineMessage<{ day: string; time: string }>({
  id: "maintenance.when.dayAt",
  defaultMessage: "{day} at {time}",
});

const dateAt = defineMessage<{ date: string; time: string }>({
  id: "maintenance.when.dateAt",
  defaultMessage: "on {date} at {time}",
});

/** "in 25 minutes (18:30)", "tomorrow at 07:00", "on Saturday 14 November at 07:00". */
export function formatWhen(intl: IntlShape, startsAt: string, now: Date): string {
  const start = new Date(startsAt);
  const time = intl.formatTime(start, { hour: "2-digit", minute: "2-digit" });
  const when = whenKind(start, now);
  switch (when.kind) {
    case "minutes":
      return intl.formatMessage(inMinutes, {
        relative: intl.formatRelativeTime(when.minutes, "minute"),
        time,
      });
    case "today":
    case "tomorrow":
      return intl.formatMessage(dayAt, {
        day: intl.formatRelativeTime(when.kind === "today" ? 0 : 1, "day", { numeric: "auto" }),
        time,
      });
    case "date":
      return intl.formatMessage(dateAt, {
        date: intl.formatDate(start, { weekday: "long", day: "numeric", month: "long" }),
        time,
      });
  }
}

/** The current time, every `ms`. */
export function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

/**
 * Keeps `--ygg-banner-height` on the document at the banner's height, so pages sized to the
 * viewport (the annotation workspace) leave room for it.
 */
function useHeightVariable(element: HTMLElement | null): void {
  useEffect(() => {
    if (!element) return;
    const root = document.documentElement;
    const set = () => root.style.setProperty("--ygg-banner-height", `${element.offsetHeight}px`);
    set();
    const observer = new ResizeObserver(set);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--ygg-banner-height");
    };
  }, [element]);
}

function Content({ banner, onDismiss }: { banner: Banner; onDismiss: (id: string) => void }) {
  const intl = useIntl();
  const now = useNow(30_000);
  switch (banner.kind) {
    case "none":
      return null;
    case "new-version":
      return (
        <>
          <RefreshCw aria-hidden className="size-4 shrink-0" />
          <p className="min-w-0 flex-1">
            <FormattedMessage {...messages.newVersion} />
          </p>
          <Button onPress={() => location.reload()} data-guide="maintenance-reload">
            <FormattedMessage {...messages.reload} />
          </Button>
        </>
      );
    default:
      return (
        <>
          <Wrench aria-hidden className="size-4 shrink-0" />
          <p className="min-w-0 flex-1">
            {banner.kind === "scheduled" ? (
              <FormattedMessage
                {...scheduledMessage}
                values={{
                  when: formatWhen(intl, banner.startsAt, new Date(now)),
                  duration: banner.durationMinutes,
                }}
              />
            ) : (
              <FormattedMessage
                {...(banner.kind === "starting" ? messages.starting : messages.inProgress)}
              />
            )}
            {banner.note && (
              <span className="ms-2 font-medium" data-guide="maintenance-note">
                {banner.note}
              </span>
            )}
          </p>
          {banner.kind === "scheduled" && banner.dismissible && (
            <IconButton
              label={intl.formatMessage(messages.dismiss)}
              icon={X}
              onPress={() => onDismiss(banner.id)}
              data-guide="maintenance-dismiss"
            />
          )}
        </>
      );
  }
}

/**
 * The maintenance banner above every page (signed in or not), in the page's flow: announced
 * windows, the platform down for one, and a newer version to reload into.
 */
export function MaintenanceBanner() {
  const query = useQuery(maintenanceQuery);
  const queryClient = useQueryClient();
  const me = useQuery(meQuery).data;
  const [tabDismissed, setDismissed] = useState(readDismissed);
  // A signed-in account's dismissal holds on every device; a visitor's for the tab.
  const dismissed = me?.maintenanceDismissed
    ? new Set([...tabDismissed, me.maintenanceDismissed])
    : tabDismissed;
  const onDismiss = (id: string) => {
    setDismissed(dismiss(id));
    if (me && !me.passkeyRequired) {
      const next: Me = { ...me, maintenanceDismissed: id };
      queryClient.setQueryData(meQuery.queryKey, next);
      dismissForAccount(id).catch(() => undefined);
    }
  };
  const firstVersion = useRef<string | undefined>(undefined);
  if (query.data && firstVersion.current === undefined) firstVersion.current = query.data.version;
  const now = useNow(30_000);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  useHeightVariable(element);
  const banner = bannerState({
    status: query.data,
    failing: query.isError && isOutage(query.error),
    firstVersion: firstVersion.current,
    dismissed,
    now,
  });
  return (
    // The live region stays in the page, so a banner appearing in it is announced.
    <div
      ref={setElement}
      role="status"
      className={cn(
        banner.kind !== "none" && "border-b bg-surface",
        banner.kind === "new-version" ? "border-info/40" : "border-warn/40",
      )}
      data-guide="maintenance-banner"
      data-state={banner.kind}
    >
      {banner.kind !== "none" && (
        <div
          className={cn(
            "flex items-center gap-3 px-4 py-2 text-sm",
            banner.kind === "new-version" ? "bg-info/10 text-info-fg" : "bg-warn/10 text-warn-fg",
          )}
        >
          <Content banner={banner} onDismiss={onDismiss} />
        </div>
      )}
    </div>
  );
}
