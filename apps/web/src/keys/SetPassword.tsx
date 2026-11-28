/**
 * The data password (owner decision, 28 Nov 2026; specs/ygg1 §11.3): with the email code it opens
 * the keys on any browser, without another device's approval. `first`: the step every account
 * takes once, after first setup or at its next unlock, before the app opens. `change`: on the
 * Security page; the bundle key is re-wrapped, so nothing is re-encrypted and nothing is lost.
 * The password never leaves the crypto worker; the server stores only the slot it wraps.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox, TextField } from "@yggdrasil/ui";
import { TriangleAlert } from "lucide-react";
import { type FormEvent, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { meQuery } from "../auth/session.ts";
import { PASSWORD_MIN_LENGTH, setDataPassword } from "../crypto/keys.ts";
import { errorMessage } from "../errors.ts";
import { toasts } from "../toasts.ts";

const messages = defineMessages({
  firstTitle: { id: "password.firstTitle", defaultMessage: "Choose your data password" },
  firstText: {
    id: "password.firstText",
    defaultMessage:
      "With the email code, it opens your data on any browser: no other device needs to approve it. Yggdrasil never sees it.",
  },
  warningTitle: { id: "password.warningTitle", defaultMessage: "Never forget this password" },
  warningText: {
    id: "password.warningText",
    defaultMessage:
      "Nobody can recover or reset it, not even Yggdrasil. If you forget it and have no remembered browser or passkey left, you lose access to every end-to-end encrypted project until one of its admins lets you back in. Save it in a password manager.",
  },
  password: { id: "password.new", defaultMessage: "Data password" },
  repeat: { id: "password.repeat", defaultMessage: "Repeat the password" },
  understood: {
    id: "password.understood",
    defaultMessage: "I saved it somewhere safe. I understand it cannot be recovered.",
  },
  save: { id: "password.save", defaultMessage: "Save password" },
  change: { id: "password.change", defaultMessage: "Change password" },
  changed: { id: "password.changed", defaultMessage: "Password changed" },
  mismatch: { id: "password.mismatch", defaultMessage: "The two passwords differ." },
  tooShort: { id: "password.tooShort", defaultMessage: "Too short." },
});

const lengthMessage = defineMessage<{ count: number }>({
  id: "password.length",
  defaultMessage:
    "At least {count, number} characters. A few unrelated words are easy to remember.",
});

export function SetPassword({
  userId,
  mode,
  nested = false,
}: {
  userId: string;
  mode: "first" | "change";
  nested?: boolean;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const save = useMutation({
    mutationFn: () => setDataPassword(queryClient, userId, password),
    onSuccess: () => {
      setPassword("");
      setRepeat("");
      setUnderstood(false);
      setSubmitted(false);
      if (mode === "change") {
        toasts.add({ title: intl.formatMessage(messages.changed), tone: "ok" }, { timeout: 5000 });
      }
    },
  });

  const tooShort = [...password].length < PASSWORD_MIN_LENGTH;
  const mismatch = password !== repeat;
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (tooShort || mismatch || !understood) return;
    save.mutate();
  };

  const Heading = nested || mode === "change" ? "h2" : "h1";
  const form = (
    <form className="flex flex-col gap-4" onSubmit={onSubmit} data-guide={`password-${mode}`}>
      {/* Lets a password manager file the password under this account. */}
      <input
        type="text"
        autoComplete="username"
        value={me?.email ?? ""}
        readOnly
        hidden
        aria-hidden
      />
      <div
        role="note"
        className="flex items-start gap-3 rounded-panel border border-warn/40 bg-warn/10 p-3 text-sm text-warn-fg"
        data-guide="password-warning"
      >
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
        <div className="flex flex-col gap-1">
          <p className="font-semibold">
            <FormattedMessage {...messages.warningTitle} />
          </p>
          <p>
            <FormattedMessage {...messages.warningText} />
          </p>
        </div>
      </div>
      <TextField
        label={intl.formatMessage(messages.password)}
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={setPassword}
        isRequired
        isInvalid={submitted && tooShort}
        errorMessage={intl.formatMessage(messages.tooShort)}
        description={intl.formatMessage(lengthMessage, { count: PASSWORD_MIN_LENGTH })}
        data-guide="password-new"
      />
      <TextField
        label={intl.formatMessage(messages.repeat)}
        type="password"
        autoComplete="new-password"
        value={repeat}
        onChange={setRepeat}
        isRequired
        isInvalid={submitted && !tooShort && mismatch}
        errorMessage={intl.formatMessage(messages.mismatch)}
        data-guide="password-repeat"
      />
      <Checkbox
        isSelected={understood}
        onChange={setUnderstood}
        isInvalid={submitted && !understood}
        data-guide="password-understood"
      >
        <FormattedMessage {...messages.understood} />
      </Checkbox>
      <div>
        <Button
          type="submit"
          variant="primary"
          isPending={save.isPending}
          data-guide="password-save"
        >
          <FormattedMessage {...(mode === "first" ? messages.save : messages.change)} />
        </Button>
      </div>
      <p role="alert" className="text-xs text-error-fg empty:hidden">
        {save.isError ? errorMessage(intl, save.error) : null}
      </p>
    </form>
  );

  if (mode === "change") return form;
  return (
    <section
      className="mx-auto flex max-w-2xl flex-col gap-4 rounded-panel border border-line bg-surface p-6"
      data-guide="password-first-panel"
    >
      <Heading className="text-xl font-semibold">
        <FormattedMessage {...messages.firstTitle} />
      </Heading>
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.firstText} />
      </p>
      {form}
    </section>
  );
}
