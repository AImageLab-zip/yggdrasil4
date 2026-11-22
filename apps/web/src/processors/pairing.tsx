/**
 * Pairing codes for processors and export workers another institution runs (architecture §12,
 * `specs/processor/api-v1.md` §4.2). The admin gets a short code and gives it to the operator,
 * who enters it in the program (`ygg-processor pair`, `ygg-export-worker pair`); the program
 * sends its descriptor file and public keys, and the register dialogs fill themselves from them.
 * After the usual signed registration, `completePairing` hands the program the project's root as
 * the admin's verified log has it; the program collects its token itself. Nothing is copied by
 * hand, and nothing about keys or roots is shown.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button, TextField } from "@yggdrasil/ui";
import { Copy, RefreshCw } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { toBase64 } from "../crypto/keys.ts";
import { errorMessage } from "../errors.ts";
import { formatDateTime } from "../i18n/DateTime.tsx";
import type { PublicKeys } from "./descriptor.ts";

export type Pairing = Schemas["PairingOut"];
export type PairingKind = Schemas["ProcessorKind"];

const messages = defineMessages({
  start: { id: "processors.pairing.start", defaultMessage: "Pair with a code" },
  code: { id: "processors.pairing.code", defaultMessage: "Code" },
  command: { id: "processors.pairing.command", defaultMessage: "Command" },
  copy: { id: "processors.pairing.copy", defaultMessage: "Copy" },
  copied: { id: "processors.pairing.copied", defaultMessage: "Copied." },
  waiting: { id: "processors.pairing.waiting", defaultMessage: "Waiting for it to connect…" },
  expired: { id: "processors.pairing.expired", defaultMessage: "Code expired." },
  again: { id: "processors.pairing.again", defaultMessage: "New code" },
  byHand: { id: "processors.pairing.byHand", defaultMessage: "Enter by hand" },
  withCode: { id: "processors.pairing.withCode", defaultMessage: "Pair with a code instead" },
  connected: { id: "processors.pairing.connected", defaultMessage: "Connected." },
});

const expiresMessage = defineMessage<{ time: string }>({
  id: "processors.pairing.expires",
  defaultMessage: "Works once, until {time}.",
});

export const foundMessage = defineMessage<{ name: string; version: string }>({
  id: "processors.pairing.found",
  defaultMessage: "{name} {version} is ready to connect.",
});

const path = (projectId: string) => ({ path: { project_id: projectId } });
const pairingPath = (projectId: string, pairingId: string) => ({
  path: { project_id: projectId, pairing_id: pairingId },
});

export async function createPairing(
  projectId: string,
  kind: PairingKind,
): Promise<Schemas["PairingCreated"]> {
  return unwrap(
    await api.POST("/v1/projects/{project_id}/pairings", {
      params: path(projectId),
      body: { kind },
    }),
  );
}

export async function cancelPairing(projectId: string, pairingId: string): Promise<void> {
  unwrap(
    await api.DELETE("/v1/projects/{project_id}/pairings/{pairing_id}", {
      params: pairingPath(projectId, pairingId),
    }),
  );
}

/** Hex (as `useProjectRoot` gives it) to bytes. */
function bytesOfHex(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/**
 * Hand the program of a pairing its registration and the project's root (hex, from the verified
 * log): it then collects its token and checks the log against that root.
 */
export async function completePairing(
  projectId: string,
  pairingId: string,
  processorId: string,
  root: string,
): Promise<Pairing> {
  return unwrap(
    await api.POST("/v1/projects/{project_id}/pairings/{pairing_id}/complete", {
      params: pairingPath(projectId, pairingId),
      body: { processor: processorId, root: toBase64(bytesOfHex(root)) },
    }),
  );
}

/** What a program sent with the code, ready for the register dialogs. */
export interface Entered {
  readonly pairing: Pairing;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly keys: PublicKeys;
}

export function enteredOf(pairing: Pairing): Entered | null {
  if (pairing.status !== "entered" || !pairing.descriptorBytes || !pairing.publicKeys) return null;
  const binary = atob(pairing.descriptorBytes);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { pairing, bytes, keys: pairing.publicKeys };
}

/**
 * The pairing step of a register dialog: a button, then the code with the command to give the
 * operator, until the program enters it (`onEntered`) or the code expires.
 */
export function PairingCode({
  projectId,
  kind,
  program,
  onEntered,
}: {
  projectId: string;
  kind: PairingKind;
  /** `ygg-processor` or `ygg-export-worker`. */
  program: string;
  onEntered: (entered: Entered) => void;
}): ReactNode {
  const intl = useIntl();
  const [copied, setCopied] = useState(false);
  const create = useMutation({ mutationFn: () => createPairing(projectId, kind) });
  const made = create.data;
  const [now, setNow] = useState(() => Date.now());
  const expired = made !== undefined && Date.parse(made.pairing.expiresAt) <= now;
  const polled = useQuery({
    queryKey: ["projects", projectId, "pairings", made?.pairing.id],
    queryFn: async () =>
      unwrap(
        await api.GET("/v1/projects/{project_id}/pairings/{pairing_id}", {
          params: pairingPath(projectId, made?.pairing.id ?? ""),
        }),
      ),
    enabled: made !== undefined && !expired,
    refetchInterval: 2000,
    retry: false,
    gcTime: 0,
  });
  // The code stops working at its expiry: say so then, without waiting for a refetch.
  useEffect(() => {
    if (!made) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [made]);
  const reported = useRef<string | null>(null);
  useEffect(() => {
    const entered = polled.data ? enteredOf(polled.data) : null;
    if (entered && reported.current !== entered.pairing.id) {
      reported.current = entered.pairing.id;
      onEntered(entered);
    }
  }, [polled.data, onEntered]);
  // A code nobody entered stops working when the dialog closes.
  const open = useRef<string | null>(null);
  open.current = made && polled.data?.status !== "entered" ? made.pairing.id : null;
  useEffect(
    () => () => {
      if (open.current) void cancelPairing(projectId, open.current).catch(() => undefined);
    },
    [projectId],
  );

  if (!made) {
    return (
      <div className="flex flex-col gap-2" data-guide="pairing-start">
        <Button
          variant="primary"
          className="self-start"
          isPending={create.isPending}
          onPress={() => create.mutate()}
        >
          <FormattedMessage {...messages.start} />
        </Button>
        {create.error && (
          <p role="alert" className="text-sm text-error-fg">
            {errorMessage(intl, create.error)}
          </p>
        )}
      </div>
    );
  }
  const command = `${program} pair ${made.code} --url ${globalThis.location?.origin ?? ""}`;
  return (
    <div className="flex flex-col gap-3" data-guide="pairing-code">
      <div className="flex flex-col gap-1">
        <span className="text-sm text-fg-muted">
          <FormattedMessage {...messages.code} />
        </span>
        <p
          className="font-mono text-2xl font-semibold tracking-widest"
          data-guide="pairing-code-value"
        >
          {made.code}
        </p>
      </div>
      <div className="flex items-end gap-2">
        <TextField
          className="min-w-0 flex-1"
          label={intl.formatMessage(messages.command)}
          value={command}
          isReadOnly
          data-guide="pairing-command"
        />
        <Button
          onPress={() =>
            void navigator.clipboard?.writeText(command).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          <Copy aria-hidden />
          <FormattedMessage {...messages.copy} />
        </Button>
      </div>
      {copied && (
        <span role="status" className="text-sm text-ok-fg">
          <FormattedMessage {...messages.copied} />
        </span>
      )}
      {expired ? (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-sm text-warn-fg">
            <FormattedMessage {...messages.expired} />
          </p>
          <Button
            onPress={() => {
              reported.current = null;
              create.mutate();
            }}
          >
            <RefreshCw aria-hidden />
            <FormattedMessage {...messages.again} />
          </Button>
        </div>
      ) : (
        <>
          <p className="text-sm text-fg-muted">
            {intl.formatMessage(expiresMessage, {
              time: formatDateTime(intl, made.pairing.expiresAt, "time"),
            })}
          </p>
          <p role="status" className="text-sm" data-guide="pairing-waiting">
            <FormattedMessage {...messages.waiting} />
          </p>
        </>
      )}
      {polled.error && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, polled.error)}
        </p>
      )}
    </div>
  );
}

/** The switch between pairing and entering the details by hand. */
export function PairingModeSwitch({
  pairing,
  onChange,
}: {
  pairing: boolean;
  onChange: (pairing: boolean) => void;
}): ReactNode {
  return (
    <Button
      variant="ghost"
      className="self-start"
      onPress={() => onChange(!pairing)}
      data-guide="pairing-mode"
    >
      <FormattedMessage {...(pairing ? messages.byHand : messages.withCode)} />
    </Button>
  );
}

/** The line a register dialog shows once the paired program is registered. */
export function PairingConnected(): ReactNode {
  return (
    <p role="status" className="text-sm text-ok-fg" data-guide="pairing-connected">
      <FormattedMessage {...messages.connected} />
    </p>
  );
}
