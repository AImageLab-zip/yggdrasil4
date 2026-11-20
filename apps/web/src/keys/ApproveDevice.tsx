import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button, TextField } from "@yggdrasil/ui";
import { Check, X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Form } from "react-aria-components";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { ApiError } from "../api/client.ts";
import { keyWorker, latestBundle } from "../crypto/keys.ts";
import { errorMessage } from "../errors.ts";
import { toasts } from "../toasts.ts";
import {
  type Approval,
  cancelApproval,
  getApproval,
  lookupApproval,
  sendKey,
  sendNonce,
} from "./approval.ts";

const messages = defineMessages({
  title: { id: "approveDevice.title", defaultMessage: "Approve a new device" },
  text: {
    id: "approveDevice.text",
    defaultMessage: "Enter or scan the code shown on the locked device.",
  },
  codeLabel: { id: "approveDevice.codeLabel", defaultMessage: "Code on new device" },
  find: { id: "approveDevice.find", defaultMessage: "Continue" },
  notFound: {
    id: "approveDevice.notFound",
    defaultMessage: "Code not found or expired.",
  },
  ownRequest: {
    id: "approveDevice.ownRequest",
    defaultMessage: "That's this browser's code. Enter it on another device.",
  },
  waiting: { id: "approveDevice.waiting", defaultMessage: "Waiting for device…" },
  compare: {
    id: "approveDevice.compare",
    defaultMessage: "Same code on the new device? Approve only if it's yours: it gets your keys.",
  },
  verificationLabel: {
    id: "approveDevice.verificationLabel",
    defaultMessage: "Verification code",
  },
  match: { id: "approveDevice.match", defaultMessage: "The codes match" },
  differ: { id: "approveDevice.differ", defaultMessage: "They differ" },
  approved: {
    id: "approveDevice.approved",
    defaultMessage: "Device approved",
  },
  refused: {
    id: "approveDevice.refused",
    defaultMessage: "Request cancelled.",
  },
});

/**
 * The trusted device's side of a device approval (specs/ygg1 §11.6): finds the request by the
 * code the new device shows, sends a nonce, checks the revealed key against its commitment and,
 * once the person confirms both devices show the same verification code, sends the bundle key
 * sealed to it. `initialCode` comes from the QR code's link.
 */
export function ApproveDevice({ userId, initialCode }: { userId: string; initialCode?: string }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [typed, setTyped] = useState(initialCode ?? "");
  const [request, setRequest] = useState<Approval>();
  const [code, setCode] = useState<string>();
  const [refused, setRefused] = useState(false);

  const reset = () => {
    setRequest(undefined);
    setCode(undefined);
  };

  const find = useMutation({
    mutationFn: async (value: string) => {
      setRefused(false);
      const found = await lookupApproval(value);
      if (found.mine) throw new Error("own-request");
      const nonce = await keyWorker().answerApproval(userId, found.id, found.commitment);
      setRequest(await sendNonce(found.id, nonce));
    },
  });

  const requestId = request?.id;
  const progress = useQuery({
    queryKey: ["keys", "approving", requestId],
    queryFn: async () => {
      if (!requestId) return null;
      const current = await getApproval(requestId);
      if (current.publicKey) setCode(await keyWorker().checkApproval(requestId, current.publicKey));
      return current;
    },
    enabled: !!requestId && !code,
    refetchInterval: 1500,
    retry: false,
    gcTime: 0,
  });

  const approve = useMutation({
    mutationFn: async () => {
      if (!requestId) return;
      const latest = await latestBundle(queryClient, userId);
      await sendKey(requestId, await keyWorker().approve(latest, requestId));
    },
    onSuccess: () => {
      reset();
      setTyped("");
      // The QR link's code is spent: a reload must not fill it in again.
      void navigate({ to: "/account/security", search: {}, replace: true });
      toasts.add({ title: intl.formatMessage(messages.approved), tone: "ok" }, { timeout: 5000 });
    },
  });
  const refuse = useMutation({
    mutationFn: async () => {
      if (!requestId) return;
      await keyWorker().dropApproval(requestId);
      await cancelApproval(requestId);
    },
    onSettled: () => {
      reset();
      setRefused(true);
    },
  });

  const onFind = (event: FormEvent) => {
    event.preventDefault();
    find.mutate(typed);
  };

  const failure = (() => {
    const error = find.error ?? progress.error ?? approve.error;
    if (!error) return null;
    if (error instanceof ApiError && error.status === 404) {
      return intl.formatMessage(messages.notFound);
    }
    if (error instanceof Error && error.message === "own-request") {
      return intl.formatMessage(messages.ownRequest);
    }
    return errorMessage(intl, error);
  })();

  return (
    <section
      className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-4"
      data-guide="approve-device"
    >
      <h2 className="text-sm font-semibold">
        <FormattedMessage {...messages.title} />
      </h2>
      {!request && (
        <p className="text-xs text-fg-muted">
          <FormattedMessage {...messages.text} />
        </p>
      )}
      {!request && (
        <Form onSubmit={onFind} className="flex flex-wrap items-end gap-2">
          <TextField
            label={intl.formatMessage(messages.codeLabel)}
            value={typed}
            onChange={setTyped}
            autoComplete="off"
            spellCheck="false"
            isRequired
            mono
            data-guide="approve-device-code"
          />
          <Button type="submit" isPending={find.isPending} data-guide="approve-device-find">
            <FormattedMessage {...messages.find} />
          </Button>
        </Form>
      )}
      {request && !code && (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.waiting} />
        </p>
      )}
      {code && (
        <div className="flex flex-col gap-2">
          <p className="text-sm">
            <FormattedMessage {...messages.compare} />
          </p>
          <span className="text-xs text-fg-muted">
            <FormattedMessage {...messages.verificationLabel} />
          </span>
          <span
            className="font-mono text-3xl font-semibold tracking-widest"
            data-guide="approve-device-verification"
            translate="no"
          >
            {code}
          </span>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              onPress={() => approve.mutate()}
              isPending={approve.isPending}
              isDisabled={refuse.isPending}
              data-guide="approve-device-match"
            >
              <Check aria-hidden />
              <FormattedMessage {...messages.match} />
            </Button>
            <Button
              onPress={() => refuse.mutate()}
              isPending={refuse.isPending}
              isDisabled={approve.isPending}
              data-guide="approve-device-differ"
            >
              <X aria-hidden />
              <FormattedMessage {...messages.differ} />
            </Button>
          </div>
        </div>
      )}
      {refused && (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.refused} />
        </p>
      )}
      <p role="alert" className="text-xs text-error-fg empty:hidden">
        {failure}
      </p>
    </section>
  );
}
