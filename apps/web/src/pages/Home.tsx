import { useQuery } from "@tanstack/react-query";
import { defineMessage, defineMessages, FormattedMessage } from "react-intl";
import { meQuery } from "../auth/session.ts";

const messages = defineMessages({
  title: { id: "home.title", defaultMessage: "Projects" },
  empty: { id: "home.empty", defaultMessage: "No projects yet." },
});

const signedInAsMessage = defineMessage<{ email: string }>({
  id: "home.signedInAs",
  defaultMessage: "Signed in as {email}.",
});

/** The start page. Projects arrive in WP-14. */
export function HomePage() {
  const { data: me } = useQuery(meQuery);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-2">
      <h1 className="text-2xl font-semibold">
        <FormattedMessage {...messages.title} />
      </h1>
      {me && (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...signedInAsMessage} values={{ email: me.email }} />
        </p>
      )}
      <p className="text-sm">
        <FormattedMessage {...messages.empty} />
      </p>
    </div>
  );
}
