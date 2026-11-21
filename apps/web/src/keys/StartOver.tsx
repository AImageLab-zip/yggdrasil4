import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button, Dialog, DialogTrigger, Modal } from "@yggdrasil/ui";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import {
  keyWorker,
  persistStorage,
  type StoredBundle,
  saveStartOver,
  setKeyStatus,
} from "../crypto/keys.ts";
import { errorMessage } from "../errors.ts";
import { OperatorContact } from "../shell/OperatorContact.tsx";
import { toasts } from "../toasts.ts";
import { useSoleAdminOf } from "./soleAdmin.ts";

const messages = defineMessages({
  title: { id: "startOver.title", defaultMessage: "Lost your keys?" },
  text: {
    id: "startOver.text",
    defaultMessage: "Lost every device and passkey? Start over: admins must let you back in.",
  },
  button: { id: "startOver.button", defaultMessage: "I lost my keys: start over" },
  confirmTitle: { id: "startOver.confirmTitle", defaultMessage: "Start over with new keys?" },
  confirmText: {
    id: "startOver.confirmText",
    defaultMessage:
      "You lose access to every project until one of its admins lets you back in; they will compare a safety code with you first. Your passkeys stop opening data, other browsers where you are signed in lock, and we email you a notice. This cannot be undone.",
  },
  done: { id: "startOver.done", defaultMessage: "New keys made" },
  doneNext: {
    id: "startOver.doneNext",
    defaultMessage:
      "Projects show “Awaiting key” until an admin lets you back in. Add a passkey so this does not happen again.",
  },
  addWay: { id: "startOver.addWay", defaultMessage: "Add a passkey" },
  confirm: { id: "startOver.confirm", defaultMessage: "Start over" },
  cancel: { id: "startOver.cancel", defaultMessage: "Cancel" },
  lastAdmin: {
    id: "startOver.lastAdmin",
    defaultMessage:
      "Not possible: you are a project's only admin, and it would be left without one for good. Unlock in another browser or with a passkey. If you have neither, only this server's operator can reset your keys, and the project then has no admin.",
  },
});

const lastAdminOfMessage = defineMessage<{ projects: string }>({
  id: "startOver.lastAdminOf",
  defaultMessage:
    "Not possible: you are the only admin of {projects}, which would be left without one for good. Unlock in another browser or with a passkey. If you have neither, only this server's operator can reset your keys, and the project then has no admin.",
});

/** The server refused: the account is a project's only admin (it never admits an admin). */
export const isLastAdmin = (error: unknown): boolean =>
  error instanceof ApiError && error.slug === "last-admin";

/**
 * Starting over (specs/ygg1 §10): a new identity for a person who lost every way to unlock,
 * replacing the stored one. The email code that opened the session is all it takes, so project
 * admins accept the new keys only after comparing a safety code with the person.
 */
export function StartOver({ bundle }: { bundle: StoredBundle }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { userId } = bundle;
  // Known ahead from plaintext metadata, so the dialog says it before anything is replaced; the
  // server's refusal stays the rule.
  const soleAdmin = useSoleAdminOf(userId);

  const startOver = useMutation({
    mutationFn: async () => {
      const worker = keyWorker();
      const fresh = await worker.startOver(userId);
      await saveStartOver(queryClient, bundle, fresh);
      await persistStorage();
      setKeyStatus(queryClient, await worker.status());
    },
    // The unlock screen is gone once the new keys are in: say what happened and what follows.
    onSuccess: () => {
      toasts.add({
        title: intl.formatMessage(messages.done),
        description: intl.formatMessage(messages.doneNext),
        tone: "warn",
        action: {
          label: intl.formatMessage(messages.addWay),
          onAction: () => void navigate({ to: "/account/security" }),
        },
      });
    },
    onError: async () => {
      // The worker holds an identity the server refused: lock it away again.
      await keyWorker().lock();
    },
  });

  return (
    <div
      className="flex flex-col items-start gap-2 border-t border-line pt-4"
      data-guide="start-over"
    >
      <h2 className="text-base font-semibold">
        <FormattedMessage {...messages.title} />
      </h2>
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.text} />
      </p>
      <DialogTrigger>
        <Button variant="secondary" data-guide="start-over-button">
          <FormattedMessage {...messages.button} />
        </Button>
        <Modal>
          <Dialog title={intl.formatMessage(messages.confirmTitle)} role="alertdialog">
            {({ close }) => (
              <>
                <p className="text-sm">
                  <FormattedMessage {...messages.confirmText} />
                </p>
                <p role="alert" className="text-xs text-error-fg empty:hidden">
                  {soleAdmin.length > 0
                    ? intl.formatMessage(lastAdminOfMessage, {
                        projects: intl.formatList(
                          soleAdmin.map((project) => project.title),
                          { type: "conjunction" },
                        ),
                      })
                    : startOver.isError
                      ? isLastAdmin(startOver.error)
                        ? intl.formatMessage(messages.lastAdmin)
                        : errorMessage(intl, startOver.error)
                      : null}
                </p>
                {(soleAdmin.length > 0 || isLastAdmin(startOver.error)) && (
                  <OperatorContact className="text-xs" />
                )}
                <div className="flex justify-end gap-2">
                  <Button onPress={close} autoFocus>
                    <FormattedMessage {...messages.cancel} />
                  </Button>
                  <Button
                    variant="danger"
                    onPress={() => startOver.mutate()}
                    isDisabled={soleAdmin.length > 0 || isLastAdmin(startOver.error)}
                    isPending={startOver.isPending}
                    data-guide="start-over-confirm"
                  >
                    <FormattedMessage {...messages.confirm} />
                  </Button>
                </div>
              </>
            )}
          </Dialog>
        </Modal>
      </DialogTrigger>
    </div>
  );
}
