/**
 * Announced maintenance (architecture §42): every page polls `GET /v1/instance/maintenance` and
 * shows a banner before and during a window, and offers a reload once the API's version changes.
 * The banner's state is a pure function of the latest answers, so it is tested without a clock.
 */
import { queryOptions } from "@tanstack/react-query";
import { ApiError, api, type Schemas, unwrap } from "../api/client.ts";

export type MaintenanceStatus = Schemas["MaintenanceStatus"];

const MINUTE = 60_000;
/** Poll this often normally… */
export const SLOW_POLL = 60_000;
/** …and this often while a window is in progress or starts within `SOON`. */
export const FAST_POLL = 15_000;
const SOON = 2 * MINUTE;
/** A scheduled window this close can no longer be dismissed. */
const UNDISMISSABLE = 10 * MINUTE;
/** A scheduled window shows from this long before its start (owner, 21 Nov 2026). */
export const BANNER_LEAD = 24 * 60 * MINUTE;

/** Whether a failed poll looks like the platform being down (not a bug in the request). */
export function isOutage(error: unknown): boolean {
  if (error instanceof ApiError) return [502, 503, 504].includes(error.status);
  // fetch rejects with a TypeError when the network or the proxy refuses the connection.
  return error instanceof TypeError;
}

/** Whether the window has begun, or is about to: the platform may go away any moment. */
function imminent(status: MaintenanceStatus | undefined, now: number): boolean {
  const window = status?.window;
  if (!window) return false;
  return window.state === "in-progress" || Date.parse(window.startsAt) - now <= SOON;
}

/** How often to poll after `status` (the latest good answer), failing or not. */
export function pollInterval(
  status: MaintenanceStatus | undefined,
  now: number,
  failing = false,
): number {
  return imminent(status, now) || (failing && status?.window) ? FAST_POLL : SLOW_POLL;
}

export type Banner =
  | { readonly kind: "none" }
  | {
      readonly kind: "scheduled";
      readonly id: string;
      readonly startsAt: string;
      readonly durationMinutes: number;
      readonly dismissible: boolean;
      readonly note?: string;
    }
  | { readonly kind: "starting"; readonly note?: string }
  | { readonly kind: "in-progress"; readonly note?: string }
  | { readonly kind: "new-version" };

export interface BannerInput {
  /** The latest good answer. */
  readonly status: MaintenanceStatus | undefined;
  /** The latest poll failed as an outage does (`isOutage`). */
  readonly failing: boolean;
  /** The first version seen in this page load. */
  readonly firstVersion: string | undefined;
  /** Scheduled windows the user dismissed (this tab, and the account's on any device). */
  readonly dismissed: ReadonlySet<string>;
  readonly now: number;
}

const NONE: Banner = { kind: "none" };

/** What the banner says, if anything. */
export function bannerState({
  status,
  failing,
  firstVersion,
  dismissed,
  now,
}: BannerInput): Banner {
  const window = status?.window;
  const note = window?.note ? { note: window.note } : {};
  // The platform went away while a window was due: that is the maintenance.
  if (failing) return imminent(status, now) ? { kind: "in-progress", ...note } : NONE;
  if (window?.state === "in-progress") return { kind: "in-progress", ...note };
  if (window) {
    const lead = Date.parse(window.startsAt) - now;
    if (lead <= 0) return { kind: "starting", ...note };
    const dismissible = lead >= UNDISMISSABLE;
    if (lead <= BANNER_LEAD && (!dismissible || !dismissed.has(window.id)))
      return {
        kind: "scheduled",
        id: window.id,
        startsAt: window.startsAt,
        durationMinutes: window.durationMinutes,
        dismissible,
        ...note,
      };
  }
  if (status && firstVersion !== undefined && status.version !== firstVersion)
    return { kind: "new-version" };
  return NONE;
}

export type When =
  | { readonly kind: "minutes"; readonly minutes: number }
  | { readonly kind: "today" }
  | { readonly kind: "tomorrow" }
  | { readonly kind: "date" };

/** How to say when `startsAt` is, from `now` (local calendar days). */
export function whenKind(startsAt: Date, now: Date): When {
  const lead = startsAt.getTime() - now.getTime();
  if (lead < 60 * MINUTE)
    return { kind: "minutes", minutes: Math.max(1, Math.ceil(lead / MINUTE)) };
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (day(startsAt) === day(now)) return { kind: "today" };
  if (day(startsAt) === day(tomorrow)) return { kind: "tomorrow" };
  return { kind: "date" };
}

const DISMISSED = "ygg-maintenance-dismissed";

/** The windows dismissed in this tab (sessionStorage; empty when storage is unavailable). */
export function readDismissed(): Set<string> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(DISMISSED) ?? "[]");
    return new Set(Array.isArray(value) ? value.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function dismiss(id: string): Set<string> {
  const next = readDismissed();
  next.add(id);
  try {
    sessionStorage.setItem(DISMISSED, JSON.stringify([...next].slice(-10)));
  } catch {
    // Storage refused: dismissed for this page only.
  }
  return next;
}

/**
 * The account remembers a dismissal on every device (`PUT /v1/me/maintenance-dismissal`); a
 * failure leaves the tab's dismissal only.
 */
export async function dismissForAccount(windowId: string): Promise<void> {
  await api.PUT("/v1/me/maintenance-dismissal", { body: { windowId } });
}

/** The open window and the API version, polled on every page (signed in or not). */
export const maintenanceQuery = queryOptions({
  queryKey: ["instance", "maintenance"],
  queryFn: async () => unwrap(await api.GET("/v1/instance/maintenance")),
  refetchOnWindowFocus: true,
  refetchInterval: (query) =>
    pollInterval(query.state.data, Date.now(), isOutage(query.state.error)),
});
