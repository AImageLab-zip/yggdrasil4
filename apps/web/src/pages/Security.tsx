import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { Button, buttonClasses, Dialog, DialogTrigger, Modal } from "@yggdrasil/ui";
import { MonitorSmartphone, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { Card } from "../account/Card.tsx";
import { meQuery } from "../auth/session.ts";
import {
  type BundleSlot,
  fingerprint,
  keyStatusQuery,
  keysQuery,
  keyWorker,
  latestBundle,
  relinkThisBrowser,
  saveBundle,
  trustThisDevice,
  withoutSlots,
} from "../crypto/keys.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { ApproveDevice } from "../keys/ApproveDevice.tsx";
import { SetPassword } from "../keys/SetPassword.tsx";
import { useSoleAdminOf } from "../keys/soleAdmin.ts";
import { toasts } from "../toasts.ts";

const messages = defineMessages({
  details: { id: "security.details", defaultMessage: "Details" },
  identityTitle: { id: "security.identityTitle", defaultMessage: "Fingerprint" },
  identityText: {
    id: "security.identityText",
    defaultMessage: "Changes only if you start over.",
  },
  browserTitle: { id: "security.browserTitle", defaultMessage: "This browser" },
  oneWay: {
    id: "security.oneWay",
    defaultMessage: "Add a second way to sign in, in case you lose this one.",
  },
  device: { id: "security.device", defaultMessage: "Browser" },
  remove: { id: "security.remove", defaultMessage: "Remove" },
  removeTitle: { id: "security.removeTitle", defaultMessage: "Forget this browser?" },
  removeText: {
    id: "security.removeText",
    defaultMessage: "It will no longer open your data.",
  },
  removed: { id: "security.removed", defaultMessage: "Removed" },
  cancel: { id: "security.cancel", defaultMessage: "Cancel" },
  addPasskey: { id: "security.addPasskey", defaultMessage: "Add a passkey" },
  trustDevice: { id: "security.trustDevice", defaultMessage: "Remember this browser" },
  trusted: { id: "security.trusted", defaultMessage: "This browser is remembered" },
  removeDevice: { id: "security.removeDevice", defaultMessage: "Forget this browser" },
  passwordTitle: { id: "security.passwordTitle", defaultMessage: "Data password" },
  passwordText: {
    id: "security.passwordText",
    defaultMessage:
      "Opens your data on a new browser, with the email code. Changing it loses nothing; you need this browser unlocked to do it.",
  },
});

const soleAdminMessage = defineMessage<{ projects: string }>({
  id: "security.soleAdmin",
  defaultMessage:
    "You are the only admin of {projects}. If you lose your devices, nobody can manage it: add a second admin.",
});

export function SecurityPage() {
  usePageGuide(TOURS.security);
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const userId = me?.id ?? "";
  const { data: bundle } = useQuery({ ...keysQuery(userId), enabled: !!me });
  const { data: status } = useQuery(keyStatusQuery);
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
      await keyWorker().forgetDevice(userId);
      relinkThisBrowser(queryClient, userId);
    },
    onSuccess: done(messages.removed),
    onError: fail,
  });

  if (!bundle) return null;
  const isThisDevice = (slot: BundleSlot) => slot.id === deviceSlot.data;
  const thisSlot = bundle.slots.find(isThisDevice);
  const hasDevice = !!thisSlot;
  const label = (slot: BundleSlot) => slot.label ?? intl.formatMessage(messages.device);

  return (
    <div className="grid min-h-0 gap-4 lg:grid-cols-2 lg:items-start">
      <Card
        title={<FormattedMessage {...messages.browserTitle} />}
        action={
          <div className="flex flex-wrap gap-2">
            <Link
              to="/account/passkeys"
              className={`${buttonClasses("secondary")} h-7 px-2 text-xs hover:bg-subtle focus-visible:focus-ring`}
              data-guide="security-add-passkey"
            >
              <Plus aria-hidden />
              <FormattedMessage {...messages.addPasskey} />
            </Link>
            {hasDevice ? (
              bundle.slots.length > 1 && (
                <ConfirmRemove
                  label={thisSlot ? label(thisSlot) : ""}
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
      <Card title={<FormattedMessage {...messages.passwordTitle} />} guide="security-password">
        <p className="text-xs text-fg-muted">
          <FormattedMessage {...messages.passwordText} />
        </p>
        <SetPassword userId={userId} mode="change" />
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
