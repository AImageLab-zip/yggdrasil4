/**
 * The light entry of `@yggdrasil/cornerstone`: plugins register `StackViewer` at load time, and
 * Cornerstone (several megabytes, docs/spikes/cs3d-loaders.md) loads only when a viewer mounts.
 */
import type { ViewerProps } from "@yggdrasil/plugin-api";
import { lazy, Suspense } from "react";
import { defineMessages, useIntl } from "react-intl";

const messages = defineMessages({
  loading: { id: "stackViewer.loadingViewer", defaultMessage: "Loading the viewer…" },
});

/** Set once the viewer chunk starts loading, so `purgeViewers` knows there is something to drop. */
let engine: Promise<typeof import("./engine.ts")> | undefined;

const LazyStackViewer = lazy(() => {
  engine ??= import("./engine.ts");
  return import("./StackViewer.tsx");
});

/** The stack viewer for DICOM series and PNG or JPEG pictures (WP-23). */
export function StackViewer(props: ViewerProps) {
  const intl = useIntl();
  return (
    <Suspense
      fallback={
        <p role="status" className="p-6 text-center text-sm text-fg-muted">
          {intl.formatMessage(messages.loading)}
        </p>
      }
    >
      <LazyStackViewer {...props} />
    </Suspense>
  );
}

/** Drops every decoded image and decrypted instance Cornerstone holds (call when keys lock). */
export function purgeViewers(): void {
  void engine?.then(({ purge }) => purge());
}
