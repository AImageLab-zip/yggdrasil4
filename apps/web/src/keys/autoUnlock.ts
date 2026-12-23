import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { Me } from "../api/client.ts";
import { meQuery } from "../auth/session.ts";
import {
  type KeyStatus,
  keyStatusQuery,
  keysQuery,
  keyWorker,
  mayAutoUnlock,
  type StoredBundle,
  setKeyStatus,
} from "../crypto/keys.ts";

type AutoMethod = "device" | "passkey";
type AutoResult = { status: KeyStatus; method: AutoMethod } | null;

/** The attempt in progress, shared by the unlock screen and the account pages. */
let inFlight:
  | { userId: string; methods: readonly AutoMethod[]; result: Promise<AutoResult> }
  | undefined;

/**
 * Unlocks `bundle` without asking: this browser's device key, else (when `methods` allows it)
 * the PRF output a passkey sign-in left in the worker. Null when neither is there or both fail.
 * A call during another one waits for it rather than unlocking twice. The worker does the
 * unlocking; nothing here touches a key.
 */
export function tryAutoUnlock(
  bundle: StoredBundle,
  methods: readonly AutoMethod[] = ["device", "passkey"],
): Promise<AutoResult> {
  const running = inFlight?.userId === bundle.userId ? inFlight : undefined;
  const covered = running && methods.every((method) => running.methods.includes(method));
  if (running && covered) return running.result;
  const result = (running ? running.result : Promise.resolve(null))
    .then((earlier) => earlier ?? attempt(bundle, methods))
    .finally(() => {
      if (inFlight?.result === result) inFlight = undefined;
    });
  inFlight = { userId: bundle.userId, methods, result };
  return result;
}

async function attempt(bundle: StoredBundle, methods: readonly AutoMethod[]): Promise<AutoResult> {
  const worker = keyWorker();
  const slot = await worker.deviceSlot(bundle.userId);
  const hasDevice = slot != null && bundle.slots.some((s) => s.id === slot);
  for (const method of methods) {
    const available = method === "device" ? hasDevice : (await worker.stashedPasskey()) !== null;
    if (!available) continue;
    try {
      return { status: await worker.unlock(bundle, { kind: method }), method };
    } catch {
      // Fall through to the next method.
    }
  }
  return null;
}

/**
 * Unlocks the account's keys with this browser's device key, if it can without asking: for a project
 * the server holds the person's identity in, which opens either way (`projectIdentityQuery`).
 */
export async function unlockQuietly(queryClient: QueryClient, me: Me): Promise<void> {
  if (!me.hasKeys || !mayAutoUnlock()) return;
  const status = await queryClient.ensureQueryData(keyStatusQuery);
  if (status.unlocked && status.userId === me.id) return;
  const bundle = await queryClient.ensureQueryData(keysQuery(me.id)).catch(() => null);
  const result = bundle && (await tryAutoUnlock(bundle, ["device"]));
  if (result) setKeyStatus(queryClient, result.status);
}

/**
 * Unlocks on arrival on pages outside the key gate (the account's tabs), as the unlock screen
 * does inside it, so a reload there does not leave a trusted browser locked. Never after a
 * manual Lock (`mayAutoUnlock`), and never shows anything: the key gate keeps the choices. The
 * device key only: after a passkey the unlock screen offers to trust this browser.
 */
export function useAutoUnlock(): void {
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const userId = me?.id ?? "";
  const keys = useQuery({ ...keysQuery(userId), enabled: !!me });
  const status = useQuery(keyStatusQuery);
  const started = useRef(false);
  useEffect(() => {
    const bundle = keys.data;
    if (started.current || !bundle || !status.data || status.data.unlocked) return;
    if (!mayAutoUnlock()) return;
    started.current = true;
    void tryAutoUnlock(bundle, ["device"]).then((result) => {
      // A passkey's unlock belongs to the unlock screen, which offers to trust this browser.
      if (result?.method === "device") setKeyStatus(queryClient, result.status);
    });
  }, [keys.data, status.data, queryClient]);
}
