import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@yggdrasil/ui";
import { useEffect, useRef, useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { meQuery } from "../auth/session.ts";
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
import { toasts } from "../toasts.ts";

const messages = defineMessages({
  title: { id: "setup.title", defaultMessage: "Setting up your keys" },
  intro: {
    id: "setup.intro",
    defaultMessage: "Your keys stay in this browser. The server only stores them encrypted.",
  },
  working: { id: "setup.working", defaultMessage: "Creating your keys…" },
  saveFailed: { id: "setup.saveFailed", defaultMessage: "Keys not stored. Try again." },
  retry: { id: "setup.retry", defaultMessage: "Try again" },
  oneWay: { id: "setup.oneWay", defaultMessage: "Only this browser opens your data" },
  oneWayNext: {
    id: "setup.oneWayNext",
    defaultMessage: "Add a passkey or a second device, in case you lose it.",
  },
  addWay: { id: "setup.addWay", defaultMessage: "Add a passkey" },
});

/**
 * First-time setup, without a prompt: a new identity in the crypto worker, unlocked by a device
 * key for this browser (and by the passkey a sign-in just used, if it gave a PRF output), stored
 * with `PUT /v1/me/keys`. When that leaves a single way to unlock, a toast that stays until it is
 * closed says so and leads to the Security page, where a passkey or a second device is added.
 */
export function KeySetup({ userId, nested = false }: { userId: string; nested?: boolean }) {
  usePageGuide(TOURS["key-setup"]);
  const intl = useIntl();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: me } = useQuery(meQuery);
  const [created, setCreated] = useState<StoredBundle>();

  const Heading = nested ? "h2" : "h1";

  const setUp = useMutation({
    mutationFn: async () => {
      const worker = keyWorker();
      // A failed save keeps the bundle, so trying again stores the same identity.
      const bundle = created ?? (await worker.setUp(userId));
      setCreated(bundle);
      setKeyStatus(queryClient, await worker.status());
      await saveBundle(queryClient, null, bundle);
      await persistStorage();
      return bundle;
    },
    // KeyGate shows the app as soon as the bundle is stored, so this page is gone by now: the
    // mutation's own onSuccess still runs. Demo accounts hold nothing worth a second way in.
    onSuccess: (bundle) => {
      if (bundle.slots.length > 1 || me?.tier === "demo") return;
      toasts.add({
        title: intl.formatMessage(messages.oneWay),
        description: intl.formatMessage(messages.oneWayNext),
        tone: "warn",
        action: {
          label: intl.formatMessage(messages.addWay),
          onAction: () => void navigate({ to: "/account/security" }),
        },
      });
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
        <Heading className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
        </Heading>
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
