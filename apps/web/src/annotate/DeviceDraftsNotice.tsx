import { useSyncExternalStore } from "react";
import { defineMessages, FormattedMessage } from "react-intl";
import type { DeviceDrafts } from "./deviceDrafts.ts";

const messages = defineMessages({
  off: {
    id: "annotate.deviceDraftsOff",
    defaultMessage: "This browser is not keeping drafts; changes are saved to the server only.",
  },
});

/** Shown while writing drafts to this browser fails (private mode, a full quota). */
export function DeviceDraftsNotice({ device }: { device: DeviceDrafts }) {
  const failed = useSyncExternalStore(device.subscribe, device.getSnapshot);
  if (!failed) return null;
  return (
    <p
      role="alert"
      className="rounded-control border border-warn/40 bg-warn/10 p-2 text-xs"
      data-guide="device-drafts-off"
    >
      <FormattedMessage {...messages.off} />
    </p>
  );
}
