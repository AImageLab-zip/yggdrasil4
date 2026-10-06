import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox } from "@yggdrasil/ui";
import { Check, KeyRound } from "lucide-react";
import { useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { passkeysQuery } from "../auth/session.ts";
import {
  keyWorker,
  persistStorage,
  type StoredBundle,
  saveBundle,
  setKeyStatus,
} from "../crypto/keys.ts";
import { registerPasskey } from "../crypto/passkeys.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { RecoveryCode } from "./RecoveryCode.tsx";

const messages = defineMessages({
  title: { id: "setup.title", defaultMessage: "Set up your keys" },
  intro: {
    id: "setup.intro",
    defaultMessage:
      "Your keys encrypt and decrypt project data in this browser. The server stores them only in encrypted form and cannot read them. Choose how to unlock them.",
  },
  passkeyTitle: { id: "setup.passkeyTitle", defaultMessage: "Passkey" },
  passkeyText: {
    id: "setup.passkeyText",
    defaultMessage: "Unlock with a passkey on any device that has it. Recommended.",
  },
  addPasskey: { id: "setup.addPasskey", defaultMessage: "Add a passkey" },
  passkeyReady: { id: "setup.passkeyReady", defaultMessage: "This passkey unlocks your keys." },
  passkeyUnsupported: {
    id: "setup.passkeyUnsupported",
    defaultMessage:
      "This passkey cannot unlock keys (no PRF support). Use the recovery code, or try another passkey.",
  },
  trustDevice: { id: "setup.trustDevice", defaultMessage: "Trust this device" },
  trustDeviceText: {
    id: "setup.trustDeviceText",
    defaultMessage:
      "Unlock automatically in this browser. Leave it off on shared or public computers.",
  },
  continue: { id: "setup.continue", defaultMessage: "Continue" },
  recoveryTitle: { id: "setup.recoveryTitle", defaultMessage: "Recovery code" },
  skipRecovery: { id: "setup.skipRecovery", defaultMessage: "Skip the recovery code" },
  skipRecoveryText: {
    id: "setup.skipRecoveryText",
    defaultMessage:
      "Without a recovery code, losing your passkey means a project admin must share each project's key with you again.",
  },
  saveFailed: { id: "setup.saveFailed", defaultMessage: "The keys could not be saved." },
  retry: { id: "setup.retry", defaultMessage: "Try again" },
});

/** First-time setup: a new identity, its unlock slots, and `PUT /v1/me/keys`. */
export function KeySetup({ userId }: { userId: string }) {
  usePageGuide(TOURS["key-setup"]);
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<"options" | "recovery">("options");
  const [trustDevice, setTrustDevice] = useState(true);
  const [code, setCode] = useState<string>();
  const [created, setCreated] = useState<StoredBundle>();

  // A passkey sign-in may already have handed over a PRF output.
  const stashed = useQuery({
    queryKey: ["keys", "stashed-passkey"],
    queryFn: async () => (await keyWorker().stashedPasskey()) !== null,
    staleTime: 0,
  });
  const addPasskey = useMutation({
    mutationFn: () => registerPasskey("", { unlock: true }),
    onSuccess: async ({ canUnlock }) => {
      queryClient.setQueryData(["keys", "stashed-passkey"], canUnlock);
      await queryClient.invalidateQueries({ queryKey: passkeysQuery.queryKey });
    },
  });
  const hasPasskey = stashed.data === true;

  // The code goes to component state only, never into the mutation cache (review finding L9).
  const start = useMutation({
    mutationFn: async () => {
      setCode(await keyWorker().startSetup(userId));
      setStep("recovery");
    },
  });
  const finish = useMutation({
    mutationFn: async (recovery: boolean) => {
      const worker = keyWorker();
      // A failed save keeps the bundle, so trying again stores the same identity.
      const bundle = created ?? (await worker.finishSetup({ trustDevice, recovery }));
      setCreated(bundle);
      setCode(undefined);
      setKeyStatus(queryClient, await worker.status());
      await saveBundle(queryClient, null, bundle);
      await persistStorage();
    },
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

      {step === "options" && (
        <>
          <section className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-4">
            <h2 className="text-base font-semibold">
              <FormattedMessage {...messages.passkeyTitle} />
            </h2>
            <p className="text-sm">
              <FormattedMessage {...messages.passkeyText} />
            </p>
            {hasPasskey ? (
              <p
                className="flex items-center gap-2 text-sm text-ok-fg"
                data-guide="setup-passkey-ready"
              >
                <Check aria-hidden className="size-4" />
                <FormattedMessage {...messages.passkeyReady} />
              </p>
            ) : (
              <div>
                <Button
                  onPress={() => addPasskey.mutate()}
                  isPending={addPasskey.isPending}
                  data-guide="setup-add-passkey"
                >
                  <KeyRound aria-hidden />
                  <FormattedMessage {...messages.addPasskey} />
                </Button>
              </div>
            )}
            <p role="alert" className="text-xs text-error-fg empty:hidden">
              {addPasskey.isError
                ? errorMessage(intl, addPasskey.error)
                : addPasskey.data && !addPasskey.data.canUnlock
                  ? intl.formatMessage(messages.passkeyUnsupported)
                  : null}
            </p>
          </section>

          <section className="flex flex-col gap-1 rounded-panel border border-line bg-surface p-4">
            <Checkbox
              isSelected={trustDevice}
              onChange={setTrustDevice}
              data-guide="setup-trust-device"
            >
              <FormattedMessage {...messages.trustDevice} />
            </Checkbox>
            <p className="ps-6 text-xs text-fg-muted">
              <FormattedMessage {...messages.trustDeviceText} />
            </p>
          </section>

          <div>
            <Button
              variant="primary"
              onPress={() => start.mutate()}
              isPending={start.isPending}
              data-guide="setup-continue"
            >
              <FormattedMessage {...messages.continue} />
            </Button>
          </div>
        </>
      )}

      {step === "recovery" && (
        <section className="flex flex-col gap-4 rounded-panel border border-line bg-surface p-4">
          <h2 className="text-base font-semibold">
            <FormattedMessage {...messages.recoveryTitle} />
          </h2>
          {code && (
            <RecoveryCode
              code={code}
              onConfirmed={() => finish.mutate(true)}
              isPending={finish.isPending}
            />
          )}
          {code && hasPasskey && (
            <div className="flex flex-col items-start gap-1 border-t border-line pt-4">
              <Button
                variant="ghost"
                onPress={() => finish.mutate(false)}
                isPending={finish.isPending}
                data-guide="setup-skip-recovery"
              >
                <FormattedMessage {...messages.skipRecovery} />
              </Button>
              <p className="text-xs text-fg-muted">
                <FormattedMessage {...messages.skipRecoveryText} />
              </p>
            </div>
          )}
          {finish.isError && (
            <div role="alert" className="flex flex-col items-start gap-2 text-sm text-error-fg">
              <p>
                <FormattedMessage {...messages.saveFailed} /> {errorMessage(intl, finish.error)}
              </p>
              {created && (
                <Button onPress={() => finish.mutate(true)} isPending={finish.isPending}>
                  <FormattedMessage {...messages.retry} />
                </Button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
