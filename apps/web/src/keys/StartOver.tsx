import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Dialog, DialogTrigger, Modal } from "@yggdrasil/ui";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import {
  keyWorker,
  persistStorage,
  type StoredBundle,
  saveStartOver,
  setKeyStatus,
} from "../crypto/keys.ts";
import { errorMessage } from "../errors.ts";

const messages = defineMessages({
  title: { id: "startOver.title", defaultMessage: "Lost your keys?" },
  text: {
    id: "startOver.text",
    defaultMessage:
      "If no device of yours unlocks them and you have no passkey, start over with new keys.",
  },
  button: { id: "startOver.button", defaultMessage: "I lost my keys: start over" },
  confirmTitle: { id: "startOver.confirmTitle", defaultMessage: "Start over with new keys?" },
  confirmText: {
    id: "startOver.confirmText",
    defaultMessage:
      "Your old keys stop working on every device. Your projects show “Awaiting key” until an admin of each compares a safety code with you and shares its key again. Your other sessions and your email address are told.",
  },
  confirm: { id: "startOver.confirm", defaultMessage: "Start over" },
  cancel: { id: "startOver.cancel", defaultMessage: "Cancel" },
});

/**
 * Starting over (specs/ygg1 §10): a new identity for a person who lost every way to unlock,
 * replacing the stored one. The email code that opened the session is all it takes, so project
 * admins accept the new keys only after comparing a safety code with the person.
 */
export function StartOver({ bundle }: { bundle: StoredBundle }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { userId } = bundle;

  const startOver = useMutation({
    mutationFn: async () => {
      const worker = keyWorker();
      const fresh = await worker.startOver(userId);
      await saveStartOver(queryClient, bundle, fresh);
      await persistStorage();
      setKeyStatus(queryClient, await worker.status());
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
                  {startOver.isError ? errorMessage(intl, startOver.error) : null}
                </p>
                <div className="flex justify-end gap-2">
                  <Button onPress={close} autoFocus>
                    <FormattedMessage {...messages.cancel} />
                  </Button>
                  <Button
                    variant="danger"
                    onPress={() => startOver.mutate()}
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
