import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RpcError } from "@yggdrasil/plugin-api/rpc";
import { Button } from "@yggdrasil/ui";
import { KeyRound, MonitorSmartphone, QrCode } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import {
  type KeyStatus,
  keyWorker,
  mayAutoUnlock,
  type StoredBundle,
  setKeyStatus,
  trustThisDevice,
} from "../crypto/keys.ts";
import { evaluatePasskey } from "../crypto/passkeys.ts";
import type { UnlockMethod } from "../crypto/service.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { AskApproval } from "./AskApproval.tsx";
import { StartOver } from "./StartOver.tsx";

const messages = defineMessages({
  title: { id: "unlock.title", defaultMessage: "Unlock your keys" },
  intro: {
    id: "unlock.intro",
    defaultMessage: "Your keys are locked in this browser. Unlock them to open project data.",
  },
  unlocking: { id: "unlock.unlocking", defaultMessage: "Unlocking…" },
  withDevice: { id: "unlock.withDevice", defaultMessage: "Unlock with this device" },
  withPasskey: { id: "unlock.withPasskey", defaultMessage: "Unlock with passkey" },
  otherDeviceTitle: { id: "unlock.otherDeviceTitle", defaultMessage: "Use another device" },
  otherDeviceText: {
    id: "unlock.otherDeviceText",
    defaultMessage:
      "A device where your keys are unlocked can approve this one: it shows the same verification code as this browser.",
  },
  withOtherDevice: {
    id: "unlock.withOtherDevice",
    defaultMessage: "Approve from another device",
  },
  passkeyCannotUnlock: {
    id: "unlock.passkeyCannotUnlock",
    defaultMessage: "This passkey does not unlock your keys. Try another one or another device.",
  },
  deviceFailed: {
    id: "unlock.deviceFailed",
    defaultMessage:
      "This device's key did not unlock your keys. It is kept; use a passkey or another device, and forget this device only if it stays so.",
  },
  deviceStale: {
    id: "unlock.deviceStale",
    defaultMessage:
      "This browser holds a device key that your keys no longer list. Forget it if this device was removed.",
  },
  forgetDevice: { id: "unlock.forgetDevice", defaultMessage: "Forget this device" },
  trustTitle: { id: "unlock.trustTitle", defaultMessage: "Trust this device?" },
  trustText: {
    id: "unlock.trustText",
    defaultMessage:
      "A trusted device unlocks your keys automatically in this browser. Do not trust shared or public computers.",
  },
  trust: { id: "unlock.trust", defaultMessage: "Trust this device" },
  notNow: { id: "unlock.notNow", defaultMessage: "Not now" },
});

/**
 * Unlocks the key bundle: this device's key, a passkey, or another device's approval
 * (specs/ygg1 §11.6); a person who has none of them starts over.
 */
export function Unlock({ bundle }: { bundle: StoredBundle }) {
  usePageGuide(TOURS.unlock);
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { userId } = bundle;
  const [asking, setAsking] = useState(false);
  const [trustOffer, setTrustOffer] = useState<KeyStatus>();
  const [auto, setAuto] = useState(mayAutoUnlock());
  const autoStarted = useRef(false);

  const deviceSlot = useQuery({
    queryKey: ["keys", "device-slot", userId],
    queryFn: () => keyWorker().deviceSlot(userId),
    staleTime: 0,
  });
  const hasDevice =
    deviceSlot.data != null && bundle.slots.some((slot) => slot.id === deviceSlot.data);
  const passkeySlots = bundle.slots.flatMap((slot) =>
    slot.kind === "passkey-prf" && slot.credentialId ? [slot.credentialId] : [],
  );

  const unlocked = (status: KeyStatus, method: UnlockMethod["kind"]) => {
    // After a passkey, offer to skip it next time.
    if (method !== "device" && !hasDevice) setTrustOffer(status);
    else setKeyStatus(queryClient, status);
  };
  const unlock = useMutation({
    mutationFn: async (kind: UnlockMethod["kind"]) => {
      if (kind === "passkey" && !(await evaluatePasskey(passkeySlots))) {
        throw new RpcError("no-matching-slot", "the passkey gave no PRF output");
      }
      return keyWorker().unlock(bundle, { kind });
    },
    onSuccess: (status, kind) => unlocked(status, kind),
    onError: (_, kind) => {
      if (kind === "device") void deviceSlot.refetch();
    },
  });
  const forget = useMutation({
    mutationFn: () => keyWorker().forgetDevice(userId),
    onSuccess: () => {
      unlock.reset();
      void deviceSlot.refetch();
    },
  });
  // A key this browser keeps for a slot the bundle no longer lists, or one that failed to open.
  const staleDevice = deviceSlot.data != null && !hasDevice;
  const trust = useMutation({
    mutationFn: () => trustThisDevice(queryClient, userId),
    onSuccess: () => trustOffer && setKeyStatus(queryClient, trustOffer),
  });

  // On arrival: this device's key, else a PRF output from a passkey sign-in, without asking.
  useEffect(() => {
    if (!auto || deviceSlot.isPending || autoStarted.current) return;
    autoStarted.current = true;
    void (async () => {
      const worker = keyWorker();
      for (const method of ["device", "passkey"] as const) {
        const available =
          method === "device" ? hasDevice : (await worker.stashedPasskey()) !== null;
        if (!available) continue;
        try {
          unlocked(await worker.unlock(bundle, { kind: method }), method);
          return;
        } catch {
          // Fall through to the next method, then to the choices.
        }
      }
      setAuto(false);
    })();
  });

  const deviceFailed = unlock.isError && unlock.variables === "device";
  const failure = (() => {
    if (!unlock.isError) return null;
    const error = unlock.error;
    const method = unlock.variables;
    if (error instanceof RpcError) {
      if (method === "passkey") return intl.formatMessage(messages.passkeyCannotUnlock);
      if (method === "device") return intl.formatMessage(messages.deviceFailed);
    }
    return errorMessage(intl, error);
  })();

  if (trustOffer) {
    return (
      <Panel title={intl.formatMessage(messages.trustTitle)}>
        <p className="text-sm">
          <FormattedMessage {...messages.trustText} />
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            onPress={() => trust.mutate()}
            isPending={trust.isPending}
            data-guide="unlock-trust"
          >
            <FormattedMessage {...messages.trust} />
          </Button>
          <Button
            onPress={() => setKeyStatus(queryClient, trustOffer)}
            isDisabled={trust.isPending}
            data-guide="unlock-not-now"
          >
            <FormattedMessage {...messages.notNow} />
          </Button>
        </div>
        <p role="alert" className="text-xs text-error-fg empty:hidden">
          {trust.isError ? errorMessage(intl, trust.error) : null}
        </p>
      </Panel>
    );
  }

  if (auto) {
    return (
      <p className="mx-auto max-w-2xl text-sm text-fg-muted" role="status">
        <FormattedMessage {...messages.unlocking} />
      </p>
    );
  }

  return (
    <Panel title={intl.formatMessage(messages.title)} guide="unlock">
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.intro} />
      </p>
      <div className="flex flex-wrap gap-2">
        {hasDevice && (
          <Button
            variant="primary"
            onPress={() => unlock.mutate("device")}
            isPending={unlock.isPending && unlock.variables === "device"}
            data-guide="unlock-device"
          >
            <MonitorSmartphone aria-hidden />
            <FormattedMessage {...messages.withDevice} />
          </Button>
        )}
        {passkeySlots.length > 0 && (
          <Button
            variant={hasDevice ? "secondary" : "primary"}
            onPress={() => unlock.mutate("passkey")}
            isPending={unlock.isPending && unlock.variables === "passkey"}
            data-guide="unlock-passkey"
          >
            <KeyRound aria-hidden />
            <FormattedMessage {...messages.withPasskey} />
          </Button>
        )}
      </div>
      <div className="flex flex-col items-start gap-2 border-t border-line pt-4">
        <h2 className="text-base font-semibold">
          <FormattedMessage {...messages.otherDeviceTitle} />
        </h2>
        {asking ? (
          <AskApproval bundle={bundle} onCancel={() => setAsking(false)} />
        ) : (
          <>
            <p className="text-sm text-fg-muted">
              <FormattedMessage {...messages.otherDeviceText} />
            </p>
            <Button
              variant={hasDevice || passkeySlots.length > 0 ? "secondary" : "primary"}
              onPress={() => setAsking(true)}
              data-guide="unlock-other-device"
            >
              <QrCode aria-hidden />
              <FormattedMessage {...messages.withOtherDevice} />
            </Button>
          </>
        )}
      </div>
      <p role="alert" className="text-xs text-error-fg empty:hidden">
        {failure}
      </p>
      {(deviceFailed || staleDevice) && (
        <div className="flex flex-col items-start gap-2 border-t border-line pt-4">
          {staleDevice && !deviceFailed && (
            <p className="text-sm text-fg-muted">
              <FormattedMessage {...messages.deviceStale} />
            </p>
          )}
          <Button
            variant="secondary"
            onPress={() => forget.mutate()}
            isPending={forget.isPending}
            data-guide="unlock-forget-device"
          >
            <FormattedMessage {...messages.forgetDevice} />
          </Button>
          <p role="alert" className="text-xs text-error-fg empty:hidden">
            {forget.isError ? errorMessage(intl, forget.error) : null}
          </p>
        </div>
      )}
      {!asking && <StartOver bundle={bundle} />}
    </Panel>
  );
}

function Panel({ title, guide, children }: { title: string; guide?: string; children: ReactNode }) {
  return (
    <section
      className="mx-auto flex max-w-2xl flex-col gap-4 rounded-panel border border-line bg-surface p-6"
      data-guide={guide}
    >
      <h1 className="text-xl font-semibold">{title}</h1>
      {children}
    </section>
  );
}
