import { useQuery } from "@tanstack/react-query";
import { Link, Outlet } from "@tanstack/react-router";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { meQuery } from "../auth/session.ts";
import { keyStatusQuery, keysQuery } from "../crypto/keys.ts";
import { errorMessage } from "../errors.ts";
import { AutoAdmit } from "../projects/AutoAdmit.tsx";
import { KeySetup } from "./KeySetup.tsx";
import { Unlock } from "./Unlock.tsx";

const messages = defineMessages({
  loading: { id: "keys.loading", defaultMessage: "Loading…" },
  console: { id: "keys.superadminConsole", defaultMessage: "The Console opens without this step." },
  openConsole: { id: "keys.openConsole", defaultMessage: "Open the Console" },
});

/** A superadmin's way out of the key screens: the console reads plaintext metadata only. */
function ConsoleWayOut() {
  return (
    <p className="mx-auto mb-4 max-w-2xl text-sm text-fg-muted" data-guide="keys-console">
      <FormattedMessage {...messages.console} />{" "}
      <Link to="/admin" className="text-ash-600 underline focus-visible:focus-ring">
        <FormattedMessage {...messages.openConsole} />
      </Link>
    </p>
  );
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * Pages below this route need the user's keys: they show first-time setup until the account
 * has a key bundle, and the unlock screen until this tab's worker holds the identity. `nested`:
 * inside a page that has its own h1, so the key screens' titles are h2.
 */
export function KeyGate({ nested = false }: { nested?: boolean } = {}) {
  const intl = useIntl();
  const { data: me } = useQuery(meQuery);
  const userId = me?.id ?? "";
  const keys = useQuery({ ...keysQuery(userId), enabled: !!me });
  const status = useQuery(keyStatusQuery);

  if (keys.isError || status.isError) {
    return (
      <p role="alert" className="mx-auto max-w-2xl text-sm text-error-fg">
        {errorMessage(intl, keys.error ?? status.error)}
      </p>
    );
  }
  if (!keys.isSuccess || !status.isSuccess) {
    return (
      <p role="status" className="mx-auto max-w-2xl text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  }
  const wayOut = !!me?.isSuperadmin && !me.passkeyRequired && <ConsoleWayOut />;
  if (keys.data === null) {
    return (
      <>
        {wayOut}
        <KeySetup userId={userId} nested={nested} />
      </>
    );
  }
  // Keys of another identity (replaced from another session) count as locked.
  const current =
    status.data.unlocked &&
    status.data.userId === userId &&
    sameBytes(status.data.x25519, keys.data.x25519);
  if (!current) {
    return (
      <>
        {wayOut}
        <Unlock bundle={keys.data} nested={nested} />
      </>
    );
  }
  return (
    <>
      <AutoAdmit />
      <Outlet />
    </>
  );
}
