import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Badge, Button, Dialog, DialogTrigger, EmptyState, Modal, TextField } from "@yggdrasil/ui";
import { KeyRound, Plus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Form } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { api, unwrap } from "../api/client.ts";
import { meQuery, passkeysQuery, signInWithPasskey } from "../auth/session.ts";
import { fromBase64, keyStatusQuery, keysQuery, saveBundle, toBase64 } from "../crypto/keys.ts";
import {
  addPasskey,
  addPasskeySlot,
  type PasskeyAdded,
  type PasskeyCredential,
} from "../crypto/passkeys.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { toasts } from "../toasts.ts";

const messages = defineMessages({
  title: { id: "passkeys.title", defaultMessage: "Passkeys" },
  intro: {
    id: "passkeys.intro",
    defaultMessage:
      "Passkeys sign you in without an email code. Passkeys that support PRF can also unlock your keys.",
  },
  requiredTitle: { id: "passkeys.requiredTitle", defaultMessage: "Register a passkey to continue" },
  requiredText: {
    id: "passkeys.requiredText",
    defaultMessage:
      "Superadmins sign in with a passkey. Register one, then sign in with it; until then this session can do nothing else.",
  },
  continueWithPasskey: {
    id: "passkeys.continueWithPasskey",
    defaultMessage: "Sign in with the new passkey",
  },
  nameLabel: { id: "passkeys.nameLabel", defaultMessage: "Name (optional)" },
  nameDescription: {
    id: "passkeys.nameDescription",
    defaultMessage: "Where the passkey lives, such as “Work laptop” or “YubiKey”.",
  },
  add: { id: "passkeys.add", defaultMessage: "Add passkey" },
  added: { id: "passkeys.added", defaultMessage: "Passkey added" },
  addedUnlocks: {
    id: "passkeys.addedUnlocks",
    defaultMessage: "Passkey added. It signs in and unlocks your keys.",
  },
  addedNoPrf: {
    id: "passkeys.addedNoPrf",
    defaultMessage:
      "Passkey added. It signs in, but it does not unlock your keys: the authenticator has no PRF support.",
  },
  addedLocked: {
    id: "passkeys.addedLocked",
    defaultMessage:
      "Passkey added. It signs in, but it does not unlock your keys: they were locked. Unlock them, then add a passkey on the Security page.",
  },
  listLabel: { id: "passkeys.listLabel", defaultMessage: "Registered passkeys" },
  empty: { id: "passkeys.empty", defaultMessage: "No passkeys yet." },
  emptyNext: {
    id: "passkeys.emptyNext",
    defaultMessage: "Add one to sign in without a code and to unlock your keys.",
  },
  unnamed: { id: "passkeys.unnamed", defaultMessage: "Unnamed passkey" },
  synced: { id: "passkeys.synced", defaultMessage: "Synced" },
  prf: { id: "passkeys.prf", defaultMessage: "Unlocks keys" },
  prfNoSlot: { id: "passkeys.prfNoSlot", defaultMessage: "Supports unlocking" },
  addSlot: { id: "passkeys.addSlot", defaultMessage: "Unlock keys with it" },
  slotAdded: {
    id: "passkeys.slotAdded",
    defaultMessage: "This passkey now unlocks your keys.",
  },
  slotNoPrf: {
    id: "passkeys.slotNoPrf",
    defaultMessage: "The authenticator gave no PRF output: this passkey cannot unlock your keys.",
  },
  delete: { id: "passkeys.delete", defaultMessage: "Delete" },
  deleteTitle: { id: "passkeys.deleteTitle", defaultMessage: "Delete this passkey?" },
  cancel: { id: "passkeys.cancel", defaultMessage: "Cancel" },
  deleted: { id: "passkeys.deleted", defaultMessage: "Passkey deleted" },
  loading: { id: "passkeys.loading", defaultMessage: "Loading passkeys…" },
  lockedText: {
    id: "passkeys.lockedText",
    defaultMessage:
      "Your keys are locked in this tab: a passkey added now signs in, but does not unlock your keys.",
  },
  lockedUnlock: { id: "passkeys.lockedUnlock", defaultMessage: "Unlock your keys" },
  notRemovable: {
    id: "passkeys.notRemovable",
    defaultMessage:
      "To delete a passkey, sign in with a passkey that unlocks your keys. A session from an email code cannot delete passkeys.",
  },
});

const ADDED: Record<PasskeyAdded, { id: string; defaultMessage: string }> = {
  unlocks: messages.addedUnlocks,
  "no-prf": messages.addedNoPrf,
  locked: messages.addedLocked,
  "sign-in": messages.added,
};

const detailsMessage = defineMessage<{ created: string; lastUsed: string }>({
  id: "passkeys.details",
  defaultMessage:
    "Added {created} · {lastUsed, select, never {never used} other {last used {lastUsed}}}",
});

const deleteTextMessage = defineMessage<{ name: string }>({
  id: "passkeys.deleteText",
  defaultMessage:
    "{name} will no longer sign in to this account or unlock its keys, and the sessions it signed in end. Remove it from the authenticator as well.",
});

export function PasskeysPage() {
  usePageGuide(TOURS.passkeys);
  const intl = useIntl();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const passkeys = useQuery(passkeysQuery);
  const [name, setName] = useState("");
  const required = me?.passkeyRequired ?? false;
  const bundle = useQuery({ ...keysQuery(me?.id ?? ""), enabled: !!me && !required });
  const keyStatus = useQuery(keyStatusQuery);
  const locked = !!bundle.data && keyStatus.data?.unlocked === false;

  // With the keys unlocked here, the same ceremony also adds the passkey's key slot.
  const register = useMutation({
    mutationFn: (passkeyName: string) => addPasskey(queryClient, me?.id ?? "", passkeyName),
    onSuccess: async ({ added }) => {
      setName("");
      const title = intl.formatMessage(ADDED[added]);
      if (added === "unlocks" || added === "sign-in") {
        toasts.add({ title, tone: "ok" }, { timeout: 5000 });
      } else {
        toasts.add({ title, tone: "warn" });
      }
      await queryClient.invalidateQueries({ queryKey: passkeysQuery.queryKey });
    },
  });
  // Which passkeys hold a key slot: "Unlocks keys" says so, not merely PRF support (WP-107).
  const slotted = new Set(
    (bundle.data?.slots ?? []).flatMap((slot) =>
      slot.credentialId ? [toBase64(slot.credentialId)] : [],
    ),
  );
  const addSlot = useMutation({
    mutationFn: (passkey: PasskeyCredential) =>
      addPasskeySlot(queryClient, me?.id ?? "", fromBase64(passkey.credentialId)),
    onSuccess: (added) => {
      toasts.add(
        {
          title: intl.formatMessage(added ? messages.slotAdded : messages.slotNoPrf),
          tone: added ? "ok" : "warn",
        },
        { timeout: 5000 },
      );
    },
    onError: (error) => toasts.add({ title: errorMessage(intl, error), tone: "error" }),
  });
  const remove = useMutation({
    mutationFn: async (passkey: PasskeyCredential) => {
      // Its key slot goes first (deleting the passkey may end this session), unless it is the
      // last way left to unlock the keys. The change is signed, so it needs the unlocked keys;
      // while they are locked the slot stays, listed on the Security page.
      const status = queryClient.getQueryData(keyStatusQuery.queryKey);
      const bundle =
        me &&
        status?.unlocked &&
        status.userId === me.id &&
        (await queryClient.fetchQuery({ ...keysQuery(me.id), staleTime: 0 }));
      if (bundle) {
        const slots = bundle.slots.filter(
          (slot) => !(slot.credentialId && toBase64(slot.credentialId) === passkey.credentialId),
        );
        if (slots.length > 0 && slots.length < bundle.slots.length) {
          await saveBundle(queryClient, bundle, { ...bundle, slots });
        }
      }
      unwrap(
        await api.DELETE("/v1/me/passkeys/{passkey_id}", {
          params: { path: { passkey_id: passkey.id } },
        }),
      );
    },
    onSuccess: async () => {
      toasts.add({ title: intl.formatMessage(messages.deleted), tone: "ok" }, { timeout: 5000 });
      await queryClient.invalidateQueries({ queryKey: passkeysQuery.queryKey });
    },
    onError: (error) => toasts.add({ title: errorMessage(intl, error), tone: "error" }),
  });
  // The restricted session ends; a new one starts from the passkey just registered.
  const upgrade = useMutation({
    mutationFn: async () => {
      await api.POST("/v1/auth/logout");
      return signInWithPasskey();
    },
    onSuccess: async (next) => {
      // Drop the old session's data but keep the `me` query itself, so the shell's observers
      // (header, account menu) see the new session instead of the removed query's data.
      queryClient.removeQueries({
        predicate: (query) => query.queryKey.length !== 1 || query.queryKey[0] !== "me",
      });
      queryClient.setQueryData(meQuery.queryKey, next);
      await navigate({ to: next.isSuperadmin ? "/admin" : "/" });
    },
    onError: async () => {
      queryClient.clear();
      queryClient.setQueryData(meQuery.queryKey, null);
      await navigate({ to: "/sign-in" });
    },
  });

  const onAdd = (event: FormEvent) => {
    event.preventDefault();
    register.mutate(name);
  };
  const when = (value: string) =>
    intl.formatDate(value, { dateStyle: "medium", timeStyle: "short" });
  const label = (passkey: PasskeyCredential) =>
    passkey.name ?? intl.formatMessage(messages.unnamed);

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

      {required && (
        <section
          className="flex flex-col gap-2 rounded-panel border border-warn bg-warn/10 p-4"
          data-guide="passkey-required"
        >
          <h2 className="text-base font-semibold">
            <FormattedMessage {...messages.requiredTitle} />
          </h2>
          <p className="text-sm">
            <FormattedMessage {...messages.requiredText} />
          </p>
          {(passkeys.data?.length ?? 0) > 0 && (
            <div>
              <Button
                variant="primary"
                onPress={() => upgrade.mutate()}
                isPending={upgrade.isPending}
                data-guide="passkey-continue"
              >
                <KeyRound aria-hidden />
                <FormattedMessage {...messages.continueWithPasskey} />
              </Button>
            </div>
          )}
        </section>
      )}

      {locked && (
        <p className="text-sm" data-guide="passkeys-locked">
          <FormattedMessage {...messages.lockedText} />{" "}
          <Link
            to="/security"
            className="rounded-control font-medium underline outline-none focus-visible:focus-ring"
          >
            <FormattedMessage {...messages.lockedUnlock} />
          </Link>
        </p>
      )}

      <Form
        onSubmit={onAdd}
        className="flex flex-wrap items-end gap-3 rounded-panel border border-line bg-surface p-4"
      >
        <TextField
          label={intl.formatMessage(messages.nameLabel)}
          description={intl.formatMessage(messages.nameDescription)}
          value={name}
          onChange={setName}
          maxLength={100}
          className="min-w-60 flex-1"
          data-guide="passkey-name"
        />
        <Button
          type="submit"
          variant="primary"
          isPending={register.isPending}
          data-guide="passkey-add"
        >
          <Plus aria-hidden />
          <FormattedMessage {...messages.add} />
        </Button>
        <p role="alert" className="w-full text-xs text-error-fg empty:hidden">
          {register.isError ? errorMessage(intl, register.error) : null}
        </p>
      </Form>

      {passkeys.isPending && (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      )}
      {passkeys.isError && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, passkeys.error)}
        </p>
      )}
      {passkeys.data?.length === 0 && (
        <EmptyState
          size="compact"
          title={<FormattedMessage {...messages.empty} />}
          description={<FormattedMessage {...messages.emptyNext} />}
          data-guide="passkeys-empty"
        />
      )}
      {!required && passkeys.data?.some((passkey) => !passkey.removable) && (
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.notRemovable} />
        </p>
      )}
      {passkeys.data && passkeys.data.length > 0 && (
        <ul
          aria-label={intl.formatMessage(messages.listLabel)}
          className="flex flex-col divide-y divide-line rounded-panel border border-line bg-surface"
          data-guide="passkeys-list"
        >
          {passkeys.data.map((passkey) => (
            <li
              key={passkey.id}
              className="flex flex-wrap items-center gap-3 p-3"
              data-guide="passkey"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 truncate text-sm font-medium">{label(passkey)}</span>
                  {passkey.backedUp && (
                    <Badge>
                      <FormattedMessage {...messages.synced} />
                    </Badge>
                  )}
                  {passkey.prf && slotted.has(passkey.credentialId) && (
                    <Badge tone="ash" data-guide="passkey-unlocks">
                      <FormattedMessage {...messages.prf} />
                    </Badge>
                  )}
                  {passkey.prf && bundle.data && !slotted.has(passkey.credentialId) && (
                    <Badge data-guide="passkey-no-slot">
                      <FormattedMessage {...messages.prfNoSlot} />
                    </Badge>
                  )}
                </div>
                <span className="text-xs text-fg-muted">
                  <FormattedMessage
                    {...detailsMessage}
                    values={{
                      created: when(passkey.createdAt),
                      lastUsed: passkey.lastUsedAt ? when(passkey.lastUsedAt) : "never",
                    }}
                  />
                </span>
              </div>
              {!required &&
                passkey.prf &&
                bundle.data &&
                !locked &&
                !slotted.has(passkey.credentialId) && (
                  <Button
                    variant="secondary"
                    onPress={() => addSlot.mutate(passkey)}
                    isPending={addSlot.isPending}
                    data-guide="passkey-add-slot"
                  >
                    <FormattedMessage {...messages.addSlot} />
                  </Button>
                )}
              {!required && passkey.removable && (
                <DialogTrigger>
                  <Button variant="secondary" data-guide="passkey-delete">
                    <FormattedMessage {...messages.delete} />
                  </Button>
                  <Modal>
                    <Dialog title={intl.formatMessage(messages.deleteTitle)} role="alertdialog">
                      {({ close }) => (
                        <>
                          <p className="text-sm">
                            <FormattedMessage
                              {...deleteTextMessage}
                              values={{ name: label(passkey) }}
                            />
                          </p>
                          <div className="flex justify-end gap-2">
                            <Button onPress={close} autoFocus>
                              <FormattedMessage {...messages.cancel} />
                            </Button>
                            <Button
                              variant="danger"
                              onPress={() => remove.mutate(passkey, { onSettled: close })}
                              isPending={remove.isPending}
                            >
                              <FormattedMessage {...messages.delete} />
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
      )}
    </div>
  );
}
