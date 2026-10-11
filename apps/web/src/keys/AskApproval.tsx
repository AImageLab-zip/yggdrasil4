import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@yggdrasil/ui";
import { useEffect, useRef, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import {
  keyWorker,
  latestBundle,
  persistStorage,
  type StoredBundle,
  saveBundle,
  setKeyStatus,
} from "../crypto/keys.ts";
import { errorMessage } from "../errors.ts";
import {
  type Approval,
  approvalLink,
  cancelApproval,
  createApproval,
  formatCode,
  getApproval,
  revealKey,
} from "./approval.ts";
import { QrCode } from "./QrCode.tsx";

const messages = defineMessages({
  asking: { id: "askApproval.asking", defaultMessage: "Asking…" },
  scan: {
    id: "askApproval.scan",
    defaultMessage:
      "On a device where your keys are unlocked, scan this QR code, or open Security and type the code.",
  },
  qrLabel: { id: "askApproval.qrLabel", defaultMessage: "QR code of the approval link" },
  codeLabel: { id: "askApproval.codeLabel", defaultMessage: "Code to type" },
  compare: {
    id: "askApproval.compare",
    defaultMessage:
      "Check that the other device shows the same verification code, then confirm there.",
  },
  verificationLabel: { id: "askApproval.verificationLabel", defaultMessage: "Verification code" },
  finishing: { id: "askApproval.finishing", defaultMessage: "Unlocking…" },
  expired: {
    id: "askApproval.expired",
    defaultMessage: "The request expired or was cancelled.",
  },
  again: { id: "askApproval.again", defaultMessage: "Ask again" },
  cancel: { id: "askApproval.cancel", defaultMessage: "Cancel" },
});

const expiresMessage = defineMessage<{ time: string }>({
  id: "askApproval.expires",
  defaultMessage: "Valid until {time}.",
});

/**
 * The new device's side of a device approval: shows a QR code and a code for a trusted device,
 * then the verification code to compare, then unlocks with the bundle key the trusted device
 * sends and adds a device key for this browser (a signed bundle update).
 */
export function AskApproval({ bundle, onCancel }: { bundle: StoredBundle; onCancel: () => void }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { userId } = bundle;
  const [request, setRequest] = useState<Approval>();
  const [code, setCode] = useState<string>();
  const done = useRef(false);
  const revealed = useRef<string | undefined>(undefined);

  const ask = useMutation({
    mutationFn: async () => {
      const { requestId, commitment } = await keyWorker().askApproval(userId);
      setRequest(await createApproval(requestId, commitment));
      setCode(undefined);
    },
  });
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    ask.mutate();
  });

  // A request left behind (cancelled, page left) is deleted with its ephemeral key.
  const requestId = request?.id;
  useEffect(
    () => () => {
      if (requestId && !done.current) {
        void cancelApproval(requestId);
        void keyWorker().dropApproval(requestId);
      }
    },
    [requestId],
  );

  const finish = useMutation({
    mutationFn: async (wrapped: Uint8Array) => {
      if (!request) return;
      const worker = keyWorker();
      const latest = await latestBundle(queryClient, userId);
      const next = await worker.finishApproval(latest, request.id, wrapped);
      done.current = true;
      await saveBundle(queryClient, latest, next);
      await cancelApproval(request.id);
      await persistStorage();
      setKeyStatus(queryClient, await worker.status());
    },
  });

  const progress = useQuery({
    queryKey: ["keys", "approval", requestId],
    queryFn: async () => {
      if (!requestId) return null;
      let current = await getApproval(requestId);
      // The key is revealed only once the trusted device's nonce is in (specs/ygg1 §11.6).
      if (current.nonce && revealed.current !== requestId) {
        const reveal = await keyWorker().revealApproval(requestId, current.nonce);
        if (!current.publicKey) current = await revealKey(requestId, reveal.publicKey);
        revealed.current = requestId;
        setCode(reveal.code);
      }
      if (current.wrapped && !finish.isPending && !finish.isSuccess) finish.mutate(current.wrapped);
      return current;
    },
    enabled: !!requestId && !finish.isPending && !finish.isSuccess,
    refetchInterval: 1500,
    retry: false,
    gcTime: 0,
  });

  const gone = progress.error instanceof ApiError && progress.error.status === 404;
  if (gone) {
    return (
      <div className="flex flex-col items-start gap-2" data-guide="ask-approval">
        <p role="alert" className="text-sm text-error-fg">
          <FormattedMessage {...messages.expired} />
        </p>
        <div className="flex gap-2">
          <Button
            onPress={() => {
              asked.current = true;
              setRequest(undefined);
              ask.mutate();
            }}
          >
            <FormattedMessage {...messages.again} />
          </Button>
          <Button variant="ghost" onPress={onCancel}>
            <FormattedMessage {...messages.cancel} />
          </Button>
        </div>
      </div>
    );
  }

  const failure = ask.error ?? finish.error ?? (gone ? null : progress.error);
  return (
    <div className="flex flex-col gap-3" data-guide="ask-approval">
      {!request && !ask.isError && (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.asking} />
        </p>
      )}
      {request && !code && (
        <>
          <p className="text-sm">
            <FormattedMessage {...messages.scan} />
          </p>
          <div className="flex flex-wrap items-center gap-4">
            <QrCode
              text={approvalLink(request.code)}
              label={intl.formatMessage(messages.qrLabel)}
            />
            <div className="flex flex-col gap-1">
              <span className="text-xs text-fg-muted">
                <FormattedMessage {...messages.codeLabel} />
              </span>
              <span
                className="font-mono text-2xl font-semibold tracking-widest"
                data-guide="approval-code"
                translate="no"
              >
                {formatCode(request.code)}
              </span>
              <span className="text-xs text-fg-muted">
                <FormattedMessage
                  {...expiresMessage}
                  values={{
                    time: intl.formatTime(new Date(request.expiresAt), { timeStyle: "short" }),
                  }}
                />
              </span>
            </div>
          </div>
        </>
      )}
      {code && !finish.isPending && (
        <div className="flex flex-col gap-1">
          <p className="text-sm">
            <FormattedMessage {...messages.compare} />
          </p>
          <span className="text-xs text-fg-muted">
            <FormattedMessage {...messages.verificationLabel} />
          </span>
          <span
            className="font-mono text-3xl font-semibold tracking-widest"
            data-guide="approval-verification"
            translate="no"
          >
            {code}
          </span>
        </div>
      )}
      {finish.isPending && (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.finishing} />
        </p>
      )}
      <p role="alert" className="text-xs text-error-fg empty:hidden">
        {failure ? errorMessage(intl, failure) : null}
      </p>
      <div>
        <Button variant="ghost" onPress={onCancel} isDisabled={finish.isPending}>
          <FormattedMessage {...messages.cancel} />
        </Button>
      </div>
    </div>
  );
}
