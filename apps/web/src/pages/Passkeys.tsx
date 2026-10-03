import {
  type PublicKeyCredentialCreationOptionsJSON,
  startRegistration,
} from "@simplewebauthn/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Badge, Button, Dialog, DialogTrigger, Modal, TextField } from "@yggdrasil/ui";
import { KeyRound, Plus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Form } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { meQuery, passkeysQuery, signInWithPasskey } from "../auth/session.ts";
import { errorMessage } from "../errors.ts";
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
  listLabel: { id: "passkeys.listLabel", defaultMessage: "Registered passkeys" },
  empty: { id: "passkeys.empty", defaultMessage: "No passkeys yet." },
  unnamed: { id: "passkeys.unnamed", defaultMessage: "Unnamed passkey" },
  synced: { id: "passkeys.synced", defaultMessage: "Synced" },
  prf: { id: "passkeys.prf", defaultMessage: "Can unlock keys" },
  delete: { id: "passkeys.delete", defaultMessage: "Delete" },
  deleteTitle: { id: "passkeys.deleteTitle", defaultMessage: "Delete this passkey?" },
  cancel: { id: "passkeys.cancel", defaultMessage: "Cancel" },
  deleted: { id: "passkeys.deleted", defaultMessage: "Passkey deleted" },
  loading: { id: "passkeys.loading", defaultMessage: "Loading passkeys…" },
});

const detailsMessage = defineMessage<{ created: string; lastUsed: string }>({
  id: "passkeys.details",
  defaultMessage:
    "Added {created} · {lastUsed, select, never {never used} other {last used {lastUsed}}}",
});

const deleteTextMessage = defineMessage<{ name: string }>({
  id: "passkeys.deleteText",
  defaultMessage:
    "{name} will no longer sign in to this account. Remove it from the authenticator as well.",
});

type PasskeyCredential = Schemas["PasskeyCredential"];

/** Registers a passkey, asking for the PRF extension so it can later unlock the key bundle. */
async function registerPasskey(name: string): Promise<PasskeyCredential> {
  const { challengeId, options } = unwrap(await api.POST("/v1/me/passkeys/options"));
  const optionsJSON = options as unknown as PublicKeyCredentialCreationOptionsJSON;
  const credential = await startRegistration({
    optionsJSON: { ...optionsJSON, extensions: { ...optionsJSON.extensions, prf: {} } },
  });
  return unwrap(
    await api.POST("/v1/me/passkeys", {
      body: { challengeId, credential: { ...credential }, name: name.trim() || null },
    }),
  );
}

export function PasskeysPage() {
  const intl = useIntl();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const passkeys = useQuery(passkeysQuery);
  const [name, setName] = useState("");
  const required = me?.passkeyRequired ?? false;

  const register = useMutation({
    mutationFn: registerPasskey,
    onSuccess: async () => {
      setName("");
      toasts.add({ title: intl.formatMessage(messages.added), tone: "ok" }, { timeout: 5000 });
      await queryClient.invalidateQueries({ queryKey: passkeysQuery.queryKey });
    },
  });
  const remove = useMutation({
    mutationFn: async (id: string) =>
      unwrap(
        await api.DELETE("/v1/me/passkeys/{passkey_id}", { params: { path: { passkey_id: id } } }),
      ),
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
      queryClient.clear();
      queryClient.setQueryData(meQuery.queryKey, next);
      await navigate({ to: "/" });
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
        <p className="text-sm">
          <FormattedMessage {...messages.empty} />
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
                  {passkey.prf && (
                    <Badge tone="ash">
                      <FormattedMessage {...messages.prf} />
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
              {!required && (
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
                              onPress={() => remove.mutate(passkey.id, { onSettled: close })}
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
