/**
 * The account's Security page is about the person's own keys: the data password, this browser's key,
 * approving another browser. Whoever needs none reads that, and is given none.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { defineMessages, FormattedMessage } from "react-intl";
import { Card } from "../account/Card.tsx";
import { meQuery } from "../auth/session.ts";
import { KeyGate } from "./KeyGate.tsx";
import { useNeedsOwnKeys } from "./ownKeys.ts";

const messages = defineMessages({
  title: { id: "securityGate.title", defaultMessage: "No data password needed" },
  text: {
    id: "securityGate.text",
    defaultMessage:
      "Your projects are server encrypted: signing in is all it takes to open them. Only end-to-end encrypted projects ask for a data password.",
  },
  passkeys: { id: "securityGate.passkeys", defaultMessage: "How you sign in" },
});

export function SecurityGate() {
  const { data: me } = useQuery(meQuery);
  const needed = useNeedsOwnKeys();
  if (needed || me?.hasKeys) return <KeyGate nested />;
  return (
    <Card title={<FormattedMessage {...messages.title} />} guide="security-not-needed">
      <p className="max-w-prose text-sm text-fg-muted">
        <FormattedMessage {...messages.text} />{" "}
        <Link
          to="/account/passkeys"
          className="rounded-control text-fg underline underline-offset-2 outline-none focus-visible:focus-ring"
        >
          <FormattedMessage {...messages.passkeys} />
        </Link>
      </p>
    </Card>
  );
}
