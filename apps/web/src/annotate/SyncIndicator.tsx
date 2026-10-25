/**
 * The workspace's sync cloud (spec §12): one icon in the top bar saying where the reader's work
 * stands, saved on the server, being saved, kept on this device while offline, or a problem.
 * Pressing it opens the details: the drafts not on the server, each with why and what to do.
 */
import { IconButton, Popover, PopoverTrigger } from "@yggdrasil/ui";
import { CloudAlert, CloudCheck, CloudOff, CloudUpload, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import type { LabelmapStore } from "./labelmaps.ts";
import type { ReviewDrafts } from "./reviews.ts";
import type { AnnotationSession } from "./session.ts";
import type { DraftSync } from "./sync.ts";
import { type SyncKind, summarize } from "./syncState.ts";
import { UnsavedDrafts, type UnsavedEntry } from "./UnsavedDrafts.tsx";

const messages = defineMessages({
  title: { id: "syncState.title", defaultMessage: "Sync" },
  synced: { id: "syncState.synced", defaultMessage: "All changes saved." },
  syncing: { id: "syncState.syncing", defaultMessage: "Saving…" },
  offline: {
    id: "syncState.offline",
    defaultMessage:
      "Offline. Changes are kept on this device and saved when the connection returns.",
  },
  problem: { id: "syncState.problem", defaultMessage: "Some changes are not saved." },
  conflicts: {
    id: "syncState.conflicts",
    defaultMessage: "An answer changed elsewhere: choose which version to keep in the task panel.",
  },
});

const retrying = defineMessage<{ code: string }>({
  id: "syncState.retrying",
  defaultMessage: "Not saved yet ({code}). Retrying.",
});

const icons: Record<SyncKind, LucideIcon> = {
  synced: CloudCheck,
  syncing: CloudUpload,
  offline: CloudOff,
  problem: CloudAlert,
};

const tones: Record<SyncKind, string> = {
  synced: "text-fg-muted",
  syncing: "text-fg-muted motion-safe:animate-pulse",
  offline: "text-warn-fg",
  problem: "text-error-fg",
};

/**
 * The drafts not on the server, as the task panel lists them (it knows which item is on screen);
 * the sync cloud shows them. A small store, so the workspace does not render on every edit.
 */
export class UnsavedBoard {
  private entries: readonly UnsavedEntry[] = [];
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): readonly UnsavedEntry[] => this.entries;

  set(entries: readonly UnsavedEntry[]): void {
    if (entries === this.entries) return;
    this.entries = entries;
    for (const listener of this.listeners) listener();
  }
}

/** `navigator.onLine`, kept current. */
function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

export interface SyncIndicatorProps {
  session: AnnotationSession;
  masks: LabelmapStore;
  reviews: ReviewDrafts;
  sync: DraftSync;
  unsaved: UnsavedBoard;
}

export function SyncIndicator({ session, masks, reviews, sync, unsaved }: SyncIndicatorProps) {
  const intl = useIntl();
  const [subscribeSlots, slotsSnapshot] = useMemo(
    () => [session.subscribe.bind(session), session.getSnapshot.bind(session)] as const,
    [session],
  );
  const slots = useSyncExternalStore(subscribeSlots, slotsSnapshot);
  const maskVersion = useSyncExternalStore(masks.subscribe, masks.getVersion);
  const verdicts = useSyncExternalStore(reviews.subscribe, reviews.getSnapshot);
  const syncState = useSyncExternalStore(sync.subscribe, sync.getSnapshot);
  const entries = useSyncExternalStore(unsaved.subscribe, unsaved.getSnapshot);
  const online = useOnline();
  const summary = useMemo(
    () =>
      summarize({
        slots: slots.values(),
        masks: masks.states(),
        reviews: verdicts.values(),
        problems: entries.length,
        online,
        running: syncState.running,
      }),
    [slots, maskVersion, masks, verdicts, entries, online, syncState.running],
  );
  const { kind } = summary;
  const label = intl.formatMessage(messages[kind]);
  return (
    <>
      <PopoverTrigger>
        <IconButton
          icon={icons[kind]}
          label={label}
          className={tones[kind]}
          data-guide="sync-state"
          data-state={kind}
        />
        <Popover
          title={intl.formatMessage(messages.title)}
          placement="bottom end"
          className="max-h-[70dvh] overflow-y-auto"
          data-guide="sync-details"
        >
          <p className="text-sm" data-guide="sync-details-state">
            {label}
          </p>
          {summary.conflicts > 0 && (
            <p className="text-sm">
              <FormattedMessage {...messages.conflicts} />
            </p>
          )}
          {summary.errors.map((code) => (
            <p key={code} className="text-sm text-error-fg">
              <FormattedMessage {...retrying} values={{ code }} />
            </p>
          ))}
          <UnsavedDrafts entries={entries} />
        </Popover>
      </PopoverTrigger>
      {/* Read out as the state changes; the button says it on focus. */}
      <span role="status" className="sr-only">
        {kind === "synced" ? "" : label}
      </span>
    </>
  );
}
