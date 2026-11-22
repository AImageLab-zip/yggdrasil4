/**
 * The last step of first setup on a shared computer (owner decision, 21 Nov 2026): this browser
 * is forgotten at sign-out, so a passkey that opens the data is the only way back in, and the app
 * does not open until one is added. Saying it is not a shared computer after all also ends it:
 * the browser is then remembered, as by default.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@yggdrasil/ui";
import { KeyRound } from "lucide-react";
import { useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { passkeysQuery } from "../auth/session.ts";
import { isSharedBrowser, type StoredBundle, setSharedBrowser } from "../crypto/keys.ts";
import { addPasskey } from "../crypto/passkeys.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";

const messages = defineMessages({
  title: { id: "sharedPasskey.title", defaultMessage: "Add a passkey" },
  text: {
    id: "sharedPasskey.text",
    defaultMessage: "This computer is forgotten when you sign out. A passkey gets you back in.",
  },
  add: { id: "sharedPasskey.add", defaultMessage: "Add a passkey" },
  notShared: { id: "sharedPasskey.notShared", defaultMessage: "Not a shared computer" },
  noPrf: {
    id: "sharedPasskey.noPrf",
    defaultMessage: "This passkey can't open your data. Try another, such as your phone.",
  },
});

/** Whether `bundle` still needs a passkey before this shared computer may open the app. */
export function needsSharedPasskey(userId: string, bundle: StoredBundle): boolean {
  return isSharedBrowser(userId) && !bundle.slots.some((slot) => slot.kind === "passkey-prf");
}

export function SharedPasskey({
  userId,
  nested = false,
  onNotShared,
}: {
  userId: string;
  nested?: boolean;
  onNotShared: () => void;
}) {
  usePageGuide(TOURS["shared-passkey"]);
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [noPrf, setNoPrf] = useState(false);
  // A passkey with a key slot updates the bundle; KeyGate then opens the app.
  const add = useMutation({
    mutationFn: async () => {
      setNoPrf(false);
      const { added } = await addPasskey(queryClient, userId);
      void queryClient.invalidateQueries({ queryKey: passkeysQuery.queryKey });
      if (added !== "unlocks") setNoPrf(true);
    },
  });
  const Heading = nested ? "h2" : "h1";
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4" data-guide="shared-passkey">
      <div className="flex flex-col gap-1">
        <Heading className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
        </Heading>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.text} />
        </p>
      </div>
      {(noPrf || add.isError) && (
        <p role="alert" className="text-sm text-error-fg">
          {noPrf ? <FormattedMessage {...messages.noPrf} /> : errorMessage(intl, add.error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          autoFocus
          isPending={add.isPending}
          onPress={() => add.mutate()}
          data-guide="shared-passkey-add"
        >
          <KeyRound aria-hidden />
          <FormattedMessage {...messages.add} />
        </Button>
        <Button
          isDisabled={add.isPending}
          onPress={() => {
            setSharedBrowser(userId, false);
            onNotShared();
          }}
          data-guide="shared-passkey-not-shared"
        >
          <FormattedMessage {...messages.notShared} />
        </Button>
      </div>
    </div>
  );
}
