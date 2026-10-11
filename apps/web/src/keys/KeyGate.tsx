import { useQuery } from "@tanstack/react-query";
import { Outlet } from "@tanstack/react-router";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { meQuery } from "../auth/session.ts";
import { keyStatusQuery, keysQuery } from "../crypto/keys.ts";
import { errorMessage } from "../errors.ts";
import { AutoAdmit } from "../projects/AutoAdmit.tsx";
import { KeySetup } from "./KeySetup.tsx";
import { Unlock } from "./Unlock.tsx";

const messages = defineMessages({
  loading: { id: "keys.loading", defaultMessage: "Loading keys…" },
});

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * Pages below this route need the user's keys: they show first-time setup until the account
 * has a key bundle, and the unlock screen until this tab's worker holds the identity.
 */
export function KeyGate() {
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
  if (keys.data === null) return <KeySetup userId={userId} />;
  // Keys of another identity (replaced from another session) count as locked.
  const current =
    status.data.unlocked &&
    status.data.userId === userId &&
    sameBytes(status.data.x25519, keys.data.x25519);
  if (!current) return <Unlock bundle={keys.data} />;
  return (
    <>
      <AutoAdmit />
      <Outlet />
    </>
  );
}
