import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { Badge, Button, Dialog, DialogTrigger, Modal } from "@yggdrasil/ui";
import { KeyRound, MonitorSmartphone, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { Card } from "../account/Card.tsx";
import { meQuery, passkeysQuery } from "../auth/session.ts";
import {
  type BundleSlot,
  fingerprint,
  keyStatusQuery,
  keysQuery,
  keyWorker,
  latestBundle,
  saveBundle,
  slotCreatedAt,
  toBase64,
  trustThisDevice,
  withoutSlots,
} from "../crypto/keys.ts";
import { addPasskey as registerPasskey } from "../crypto/passkeys.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { ApproveDevice } from "../keys/ApproveDevice.tsx";
import { useSoleAdminOf } from "../keys/soleAdmin.ts";
import { toasts } from "../toasts.ts";

const messages = defineMessages({
  intro: {
    id: "security.intro",
    defaultMessage: "Each of these opens your data on a browser.",
  },
  details: { id: "security.details", defaultMessage: "Details" },
  identityTitle: { id: "security.identityTitle", defaultMessage: "Identity fingerprint" },
  identityText: {
    id: "security.identityText",
    defaultMessage: "Admins' safety codes come from this. It changes only if you start over.",
  },
  slotsTitle: { id: "security.slotsTitle", defaultMessage: "Ways to unlock" },
  oneWay: {
    id: "security.oneWay",
    defaultMessage: "Only one way to unlock. Add a passkey or a second device.",
  },
  passkey: { id: "security.passkey", defaultMessage: "Passkey" },
  device: { id: "security.device", defaultMessage: "Device key" },
  thisDevice: { id: "security.thisDevice", defaultMessage: "This device" },
  remove: { id: "security.remove", defaultMessage: "Remove" },
  removeTitle: { id: "security.removeTitle", defaultMessage: "Remove unlock method?" },
  removeText: {
    id: "security.removeText",
    defaultMessage: "It will no longer unlock your keys.",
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
      "Passkey added. It can sign in but cannot open data (its authenticator lacks the feature).",
  },
  trustDevice: { id: "security.trustDevice", defaultMessage: "Trust this device" },
  trusted: { id: "security.trusted", defaultMessage: "This device now unlocks your keys" },
  removeDevice: { id: "security.removeDevice", defaultMessage: "Remove this device" },
});

const soleAdminMessage = defineMessage<{ projects: string }>({
  id: "security.soleAdmin",
  defaultMessage:
    "You are the only admin of {projects}. If you lose your ways to unlock, nobody can manage it: add a second admin.",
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
  const soleAdmin = useSoleAdminOf(userId, !!me);
  const { approve } = useSearch({ from: "/app/account/account-keys/security" });

  const done = (message: { id: string; defaultMessage: string }) => () => {
    toasts.add({ title: intl.formatMessage(message), tone: "ok" }, { timeout: 5000 });
    void deviceSlot.refetch();
  };
  const fail = (error: unknown) => toasts.add({ title: errorMessage(intl, error), tone: "error" });

  const addPasskey = useMutation({
    mutationFn: async () => {
      const { added } = await registerPasskey(queryClient, userId);
      void queryClient.invalidateQueries({ queryKey: passkeysQuery.queryKey });
      return added === "unlocks";
    },
    onSuccess: (canUnlock) =>
      canUnlock
        ? done(messages.passkeyAdded)()
        : toasts.add(
            { title: intl.formatMessage(messages.passkeyUnsupported), tone: "warn" },
            { timeout: 10_000 },
          ),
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
    return intl.formatMessage(messages.device);
  };
  const icon = (slot: BundleSlot) =>
    slot.kind === "passkey-prf" ? (
      <KeyRound aria-hidden className="size-4 shrink-0" />
    ) : (
      <MonitorSmartphone aria-hidden className="size-4 shrink-0" />
    );

  return (
    <div className="grid min-h-0 gap-4 lg:grid-cols-2 lg:items-start">
      <Card
        title={<FormattedMessage {...messages.slotsTitle} />}
        action={
          <div className="flex flex-wrap gap-2">
            <Button
              onPress={() => addPasskey.mutate()}
              isPending={addPasskey.isPending}
              className="h-7 px-2 text-xs"
              data-guide="security-add-passkey"
            >
              <Plus aria-hidden />
              <FormattedMessage {...messages.addPasskey} />
            </Button>
            {hasDevice ? (
              bundle.slots.length > 1 && (
                <ConfirmRemove
                  label={intl.formatMessage(messages.device)}
                  pending={removeSlot.isPending}
                  onRemove={(close) =>
                    deviceSlot.data && removeSlot.mutate(deviceSlot.data, { onSettled: close })
                  }
                >
                  <Button className="h-7 px-2 text-xs" data-guide="security-remove-device">
                    <FormattedMessage {...messages.removeDevice} />
                  </Button>
                </ConfirmRemove>
              )
            ) : (
              <Button
                onPress={() => trustDevice.mutate()}
                isPending={trustDevice.isPending}
                className="h-7 px-2 text-xs"
                data-guide="security-trust-device"
              >
                <MonitorSmartphone aria-hidden />
                <FormattedMessage {...messages.trustDevice} />
              </Button>
            )}
          </div>
        }
        guide="security-slots"
      >
        <p className="text-xs text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
        {bundle.slots.length === 1 && (
          <p role="note" className="text-xs text-warn-fg" data-guide="security-one-way">
            <FormattedMessage {...messages.oneWay} />
          </p>
        )}
        {soleAdmin.length > 0 && (
          <p role="note" className="text-xs text-warn-fg" data-guide="security-sole-admin">
            <FormattedMessage
              {...soleAdminMessage}
              values={{
                projects: intl.formatList(
                  soleAdmin.map((project) => project.title),
                  { type: "conjunction" },
                ),
              }}
            />
          </p>
        )}
        <ul
          aria-label={intl.formatMessage(messages.slotsTitle)}
          className="-mx-4 flex min-h-0 flex-col divide-y divide-line overflow-y-auto border-y border-line"
          data-guide="key-slots"
        >
          {bundle.slots.map((slot) => (
            <li
              key={slot.id}
              className="flex flex-wrap items-center gap-3 px-4 py-2.5"
              data-guide="key-slot"
              data-kind={slot.kind}
            >
              {icon(slot)}
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 truncate text-sm font-medium">{label(slot)}</span>
                  {isThisDevice(slot) && (
                    <Badge tone="ok">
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
                <ConfirmRemove
                  label={label(slot)}
                  pending={removeSlot.isPending}
                  onRemove={(close) => removeSlot.mutate(slot.id, { onSettled: close })}
                >
                  <Button
                    variant="secondary"
                    className="h-7 px-2 text-xs"
                    data-guide="key-slot-remove"
                  >
                    <FormattedMessage {...messages.remove} />
                  </Button>
                </ConfirmRemove>
              )}
            </li>
          ))}
        </ul>
        <details className="group text-sm" data-guide="security-details">
          <summary className="cursor-default rounded-control text-xs text-fg-muted outline-none hover:text-fg focus-visible:focus-ring">
            <FormattedMessage {...messages.details} />
          </summary>
          <div className="mt-2 flex flex-col gap-1">
            <span className="text-xs font-medium">
              <FormattedMessage {...messages.identityTitle} />
            </span>
            <p
              className="font-mono text-xs break-words"
              data-guide="identity-fingerprint"
              translate="no"
            >
              {ownFingerprint.data?.match(/.{1,4}/g)?.join(" ")}
            </p>
            <p className="text-xs text-fg-muted">
              <FormattedMessage {...messages.identityText} />
            </p>
          </div>
        </details>
      </Card>
      <ApproveDevice userId={userId} {...(approve ? { initialCode: approve } : {})} />
    </div>
  );
}

/** Asks before a way to unlock is removed, from the row or from the card's header alike. */
function ConfirmRemove({
  label,
  pending,
  onRemove,
  children,
}: {
  label: string;
  pending: boolean;
  onRemove: (close: () => void) => void;
  children: ReactNode;
}) {
  const intl = useIntl();
  return (
    <DialogTrigger>
      {children}
      <Modal>
        <Dialog title={intl.formatMessage(messages.removeTitle)} role="alertdialog">
          {({ close }) => (
            <>
              <p className="text-sm">
                {label}. <FormattedMessage {...messages.removeText} />
              </p>
              <div className="flex justify-end gap-2">
                <Button onPress={close} autoFocus>
                  <FormattedMessage {...messages.cancel} />
                </Button>
                <Button
                  variant="danger"
                  onPress={() => onRemove(close)}
                  isPending={pending}
                  data-guide="key-slot-remove-confirm"
                >
                  <FormattedMessage {...messages.remove} />
                </Button>
              </div>
            </>
          )}
        </Dialog>
      </Modal>
    </DialogTrigger>
  );
}
