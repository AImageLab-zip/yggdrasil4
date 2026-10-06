import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Dialog, DialogTrigger, Modal } from "@yggdrasil/ui";
import { KeyRound, LogOut, MonitorSmartphone, Plus, ScrollText } from "lucide-react";
import { useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { api, unwrap } from "../api/client.ts";
import { meQuery, passkeysQuery, sessionsQuery } from "../auth/session.ts";
import {
  type BundleSlot,
  fingerprint,
  keyStatusQuery,
  keysQuery,
  keyWorker,
  latestBundle,
  type StoredBundle,
  saveBundle,
  slotCreatedAt,
  toBase64,
  trustThisDevice,
  withoutSlots,
} from "../crypto/keys.ts";
import { registerPasskey } from "../crypto/passkeys.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { RecoveryCode } from "../keys/RecoveryCode.tsx";
import { toasts } from "../toasts.ts";

const messages = defineMessages({
  title: { id: "security.title", defaultMessage: "Security" },
  intro: {
    id: "security.intro",
    defaultMessage:
      "Your identity keys encrypt project data. They are stored on the server only in encrypted form, opened by the ways to unlock below.",
  },
  identityTitle: { id: "security.identityTitle", defaultMessage: "Identity fingerprint" },
  identityText: {
    id: "security.identityText",
    defaultMessage:
      "Safety codes that project admins compare with you are made from this identity. It changes only if your keys are reset.",
  },
  slotsTitle: { id: "security.slotsTitle", defaultMessage: "Ways to unlock" },
  passkey: { id: "security.passkey", defaultMessage: "Passkey" },
  device: { id: "security.device", defaultMessage: "Device key" },
  recovery: { id: "security.recovery", defaultMessage: "Recovery code" },
  thisDevice: { id: "security.thisDevice", defaultMessage: "This device" },
  remove: { id: "security.remove", defaultMessage: "Remove" },
  removeTitle: { id: "security.removeTitle", defaultMessage: "Remove this way to unlock?" },
  removeText: {
    id: "security.removeText",
    defaultMessage: "It will no longer unlock your keys on any device.",
  },
  removed: { id: "security.removed", defaultMessage: "Removed" },
  cancel: { id: "security.cancel", defaultMessage: "Cancel" },
  addPasskey: { id: "security.addPasskey", defaultMessage: "Add a passkey" },
  passkeyAdded: {
    id: "security.passkeyAdded",
    defaultMessage: "The passkey now unlocks your keys",
  },
  passkeyUnsupported: {
    id: "security.passkeyUnsupported",
    defaultMessage:
      "The passkey was added for sign-in, but it cannot unlock keys (no PRF support).",
  },
  trustDevice: { id: "security.trustDevice", defaultMessage: "Trust this device" },
  trusted: { id: "security.trusted", defaultMessage: "This device now unlocks your keys" },
  removeDevice: { id: "security.removeDevice", defaultMessage: "Remove this device" },
  newRecovery: { id: "security.newRecovery", defaultMessage: "New recovery code" },
  newRecoveryTitle: { id: "security.newRecoveryTitle", defaultMessage: "New recovery code" },
  newRecoveryText: {
    id: "security.newRecoveryText",
    defaultMessage:
      "Once you confirm the new code, the old one is removed from your keys. Copies of your encrypted keys made before (server backups) still open with it: if someone may have seen the old code, ask an administrator to reset your keys instead.",
  },
  recoveryReplaced: {
    id: "security.recoveryReplaced",
    defaultMessage: "New recovery code saved; the old one is removed",
  },
  sessionsTitle: { id: "security.sessionsTitle", defaultMessage: "Sessions" },
  sessionsText: {
    id: "security.sessionsText",
    defaultMessage:
      "Signs out every other browser and device signed in to this account. This one stays signed in.",
  },
  signOutOthers: { id: "security.signOutOthers", defaultMessage: "Sign out everywhere else" },
  signedOutOthers: {
    id: "security.signedOutOthers",
    defaultMessage: "Every other session is signed out",
  },
});

const addedMessage = defineMessage<{ date: string }>({
  id: "security.added",
  defaultMessage: "Added {date}",
});

export function SecurityPage() {
  usePageGuide(TOURS.security);
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const userId = me?.id ?? "";
  const { data: bundle } = useQuery({ ...keysQuery(userId), enabled: !!me });
  const { data: status } = useQuery(keyStatusQuery);
  const passkeys = useQuery(passkeysQuery);
  const deviceSlot = useQuery({
    queryKey: ["keys", "device-slot", userId],
    queryFn: () => keyWorker().deviceSlot(userId),
    enabled: !!me,
  });
  const ownFingerprint = useQuery({
    queryKey: ["keys", "fingerprint", userId],
    queryFn: () => (status?.unlocked ? fingerprint(status.x25519, status.ed25519) : null),
    enabled: !!status?.unlocked,
  });
  const [recovery, setRecovery] = useState<{
    code: string;
    latest: StoredBundle;
    next: StoredBundle;
  }>();

  const done = (message: { id: string; defaultMessage: string }) => () => {
    toasts.add({ title: intl.formatMessage(message), tone: "ok" }, { timeout: 5000 });
    void deviceSlot.refetch();
  };
  const fail = (error: unknown) => toasts.add({ title: errorMessage(intl, error), tone: "error" });

  const addPasskey = useMutation({
    mutationFn: async () => {
      const { canUnlock } = await registerPasskey("", { unlock: true });
      void queryClient.invalidateQueries({ queryKey: passkeysQuery.queryKey });
      if (!canUnlock) return false;
      const latest = await latestBundle(queryClient, userId);
      await saveBundle(queryClient, latest, await keyWorker().addPasskey(latest));
      return true;
    },
    onSuccess: (canUnlock) =>
      canUnlock
        ? done(messages.passkeyAdded)()
        : toasts.add({ title: intl.formatMessage(messages.passkeyUnsupported), tone: "warn" }),
    onError: fail,
  });
  const trustDevice = useMutation({
    mutationFn: () => trustThisDevice(queryClient, userId),
    onSuccess: done(messages.trusted),
    onError: fail,
  });
  const removeSlot = useMutation({
    mutationFn: async (slotId: string) => {
      const latest = await latestBundle(queryClient, userId);
      await saveBundle(
        queryClient,
        latest,
        withoutSlots(latest, (slot) => slot.id === slotId),
      );
      if (slotId === deviceSlot.data) await keyWorker().forgetDevice(userId);
    },
    onSuccess: done(messages.removed),
    onError: fail,
  });
  // The new code goes to component state only, never into the mutation cache (L9).
  const newRecovery = useMutation({
    mutationFn: async () => {
      const latest = await latestBundle(queryClient, userId);
      const { code, bundle: next } = await keyWorker().newRecoveryCode(latest);
      setRecovery({ code, latest, next });
    },
    onError: fail,
  });
  const saveRecovery = useMutation({
    mutationFn: async () => {
      if (recovery) await saveBundle(queryClient, recovery.latest, recovery.next);
    },
    onSuccess: () => {
      setRecovery(undefined);
      done(messages.recoveryReplaced)();
    },
    onError: fail,
  });
  const signOutOthers = useMutation({
    mutationFn: async () => unwrap(await api.POST("/v1/me/sessions/sign-out-others")),
    onSuccess: async () => {
      done(messages.signedOutOthers)();
      await queryClient.invalidateQueries({ queryKey: sessionsQuery.queryKey });
    },
    onError: fail,
  });

  if (!bundle) return null;
  const isThisDevice = (slot: BundleSlot) => slot.id === deviceSlot.data;
  const hasDevice = bundle.slots.some(isThisDevice);
  const passkeyName = (slot: BundleSlot) => {
    const id = slot.credentialId && toBase64(slot.credentialId);
    return passkeys.data?.find((passkey) => passkey.credentialId === id)?.name;
  };
  const label = (slot: BundleSlot) => {
    if (slot.kind === "passkey-prf") {
      const name = passkeyName(slot);
      return `${intl.formatMessage(messages.passkey)}${name ? ` · ${name}` : ""}`;
    }
    return intl.formatMessage(slot.kind === "device" ? messages.device : messages.recovery);
  };
  const icon = (slot: BundleSlot) =>
    slot.kind === "passkey-prf" ? (
      <KeyRound aria-hidden className="size-4 shrink-0" />
    ) : slot.kind === "device" ? (
      <MonitorSmartphone aria-hidden className="size-4 shrink-0" />
    ) : (
      <ScrollText aria-hidden className="size-4 shrink-0" />
    );

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
        </h1>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </div>

      <section className="flex flex-col gap-2 rounded-panel border border-line bg-surface p-4">
        <h2 className="text-base font-semibold">
          <FormattedMessage {...messages.identityTitle} />
        </h2>
        <p className="font-mono text-sm break-all" data-guide="identity-fingerprint" translate="no">
          {ownFingerprint.data?.match(/.{1,4}/g)?.join(" ")}
        </p>
        <p className="text-xs text-fg-muted">
          <FormattedMessage {...messages.identityText} />
        </p>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">
          <FormattedMessage {...messages.slotsTitle} />
        </h2>
        <ul
          aria-label={intl.formatMessage(messages.slotsTitle)}
          className="flex flex-col divide-y divide-line rounded-panel border border-line bg-surface"
          data-guide="key-slots"
        >
          {bundle.slots.map((slot) => (
            <li
              key={slot.id}
              className="flex flex-wrap items-center gap-3 p-3"
              data-guide="key-slot"
              data-kind={slot.kind}
            >
              {icon(slot)}
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 truncate text-sm font-medium">{label(slot)}</span>
                  {isThisDevice(slot) && (
                    <Badge tone="ash">
                      <FormattedMessage {...messages.thisDevice} />
                    </Badge>
                  )}
                </div>
                <span className="text-xs text-fg-muted">
                  <FormattedMessage
                    {...addedMessage}
                    values={{ date: intl.formatDate(slotCreatedAt(slot), { dateStyle: "medium" }) }}
                  />
                </span>
              </div>
              {bundle.slots.length > 1 && (
                <DialogTrigger>
                  <Button variant="secondary" data-guide="key-slot-remove">
                    <FormattedMessage {...messages.remove} />
                  </Button>
                  <Modal>
                    <Dialog title={intl.formatMessage(messages.removeTitle)} role="alertdialog">
                      {({ close }) => (
                        <>
                          <p className="text-sm">
                            {label(slot)}. <FormattedMessage {...messages.removeText} />
                          </p>
                          <div className="flex justify-end gap-2">
                            <Button onPress={close} autoFocus>
                              <FormattedMessage {...messages.cancel} />
                            </Button>
                            <Button
                              variant="danger"
                              onPress={() => removeSlot.mutate(slot.id, { onSettled: close })}
                              isPending={removeSlot.isPending}
                            >
                              <FormattedMessage {...messages.remove} />
                            </Button>
                          </div>
                        </>
                      )}
                    </Dialog>
                  </Modal>
                </DialogTrigger>
              )}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button
            onPress={() => addPasskey.mutate()}
            isPending={addPasskey.isPending}
            data-guide="security-add-passkey"
          >
            <Plus aria-hidden />
            <FormattedMessage {...messages.addPasskey} />
          </Button>
          {hasDevice ? (
            bundle.slots.length > 1 && (
              <Button
                onPress={() => deviceSlot.data && removeSlot.mutate(deviceSlot.data)}
                isPending={removeSlot.isPending}
                data-guide="security-remove-device"
              >
                <FormattedMessage {...messages.removeDevice} />
              </Button>
            )
          ) : (
            <Button
              onPress={() => trustDevice.mutate()}
              isPending={trustDevice.isPending}
              data-guide="security-trust-device"
            >
              <MonitorSmartphone aria-hidden />
              <FormattedMessage {...messages.trustDevice} />
            </Button>
          )}
          <Button
            onPress={() => newRecovery.mutate()}
            isPending={newRecovery.isPending}
            data-guide="security-new-recovery"
          >
            <ScrollText aria-hidden />
            <FormattedMessage {...messages.newRecovery} />
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-2 rounded-panel border border-line bg-surface p-4">
        <h2 className="text-base font-semibold">
          <FormattedMessage {...messages.sessionsTitle} />
        </h2>
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.sessionsText} />
        </p>
        <div>
          <Button
            onPress={() => signOutOthers.mutate()}
            isPending={signOutOthers.isPending}
            data-guide="security-sign-out-others"
          >
            <LogOut aria-hidden />
            <FormattedMessage {...messages.signOutOthers} />
          </Button>
        </div>
      </section>

      <Modal
        isOpen={!!recovery}
        onOpenChange={(open) => !open && setRecovery(undefined)}
        className="max-w-xl"
      >
        <Dialog title={intl.formatMessage(messages.newRecoveryTitle)}>
          {({ close }) => (
            <>
              <p className="text-sm text-fg-muted">
                <FormattedMessage {...messages.newRecoveryText} />
              </p>
              {recovery && (
                <RecoveryCode
                  code={recovery.code}
                  onConfirmed={() => saveRecovery.mutate()}
                  isPending={saveRecovery.isPending}
                />
              )}
              <div className="flex justify-end border-t border-line pt-4">
                <Button variant="ghost" onPress={close}>
                  <FormattedMessage {...messages.cancel} />
                </Button>
              </div>
            </>
          )}
        </Dialog>
      </Modal>
    </div>
  );
}
