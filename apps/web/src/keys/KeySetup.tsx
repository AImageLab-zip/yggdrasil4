import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@yggdrasil/ui";
import { useEffect, useRef, useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import {
  keyWorker,
  persistStorage,
  type StoredBundle,
  saveBundle,
  setKeyStatus,
} from "../crypto/keys.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";

const messages = defineMessages({
  title: { id: "setup.title", defaultMessage: "Setting up your keys" },
  intro: {
    id: "setup.intro",
    defaultMessage:
      "Your keys encrypt and decrypt project data in this browser, which now unlocks them. The server stores them only in encrypted form and cannot read them.",
  },
  working: { id: "setup.working", defaultMessage: "Creating your keys…" },
  saveFailed: { id: "setup.saveFailed", defaultMessage: "The keys could not be stored." },
  retry: { id: "setup.retry", defaultMessage: "Try again" },
});

/**
 * First-time setup, without a prompt: a new identity in the crypto worker, unlocked by a device
 * key for this browser (and by the passkey a sign-in just used, if it gave a PRF output), stored
 * with `PUT /v1/me/keys`. Adding a passkey is offered on the Security page.
 */
export function KeySetup({ userId }: { userId: string }) {
  usePageGuide(TOURS["key-setup"]);
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [created, setCreated] = useState<StoredBundle>();

  const setUp = useMutation({
    mutationFn: async () => {
      const worker = keyWorker();
      // A failed save keeps the bundle, so trying again stores the same identity.
      const bundle = created ?? (await worker.setUp(userId));
      setCreated(bundle);
      setKeyStatus(queryClient, await worker.status());
      await saveBundle(queryClient, null, bundle);
      await persistStorage();
    },
  });
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    setUp.mutate();
  });

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4" data-guide="key-setup">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
        </h1>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </div>
      {!setUp.isError && (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.working} />
        </p>
      )}
      {setUp.isError && (
        <div role="alert" className="flex flex-col items-start gap-2 text-sm text-error-fg">
          <p>
            <FormattedMessage {...messages.saveFailed} /> {errorMessage(intl, setUp.error)}
          </p>
          <Button onPress={() => setUp.mutate()} isPending={setUp.isPending}>
            <FormattedMessage {...messages.retry} />
          </Button>
        </div>
      )}
    </div>
  );
}
