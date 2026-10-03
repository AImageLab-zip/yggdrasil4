import { Button, TextField } from "@yggdrasil/ui";
import { type FormEvent, useState } from "react";
import { Form } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";

const messages = defineMessages({
  wordsLabel: { id: "recovery.wordsLabel", defaultMessage: "Recovery code" },
  instructions: {
    id: "recovery.instructions",
    defaultMessage:
      "Write these 24 words on paper, in order, and keep them somewhere safe. They unlock your keys if you lose your passkeys and devices. This is the only time they are shown.",
  },
  written: { id: "recovery.written", defaultMessage: "I have written it down" },
  confirmIntro: {
    id: "recovery.confirmIntro",
    defaultMessage: "Enter these words from your recovery code to confirm you wrote it down.",
  },
  confirm: { id: "recovery.confirm", defaultMessage: "Confirm" },
  back: { id: "recovery.back", defaultMessage: "Show the words again" },
  mismatch: {
    id: "recovery.mismatch",
    defaultMessage: "These words do not match. Check your copy of the recovery code.",
  },
});

const wordLabelMessage = defineMessage<{ position: number }>({
  id: "recovery.wordLabel",
  defaultMessage: "Word {position}",
});

const CHECKED_WORDS = 3;

/** Three distinct random word positions (0-based, ascending). */
function pickPositions(count: number): number[] {
  const positions = new Set<number>();
  while (positions.size < CHECKED_WORDS) {
    positions.add((crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) % count);
  }
  return [...positions].sort((a, b) => a - b);
}

/**
 * Shows a new recovery code once, then asks for three of its words at random positions.
 * `onConfirmed` runs when they match.
 */
export function RecoveryCode({
  code,
  onConfirmed,
  isPending = false,
}: {
  code: string;
  onConfirmed: () => void;
  isPending?: boolean;
}) {
  const intl = useIntl();
  const words = code.split(" ");
  const [step, setStep] = useState<"show" | "confirm">("show");
  const [positions] = useState(() => pickPositions(words.length));
  const [entered, setEntered] = useState<string[]>(() => positions.map(() => ""));
  const [mismatch, setMismatch] = useState(false);

  const onConfirm = (event: FormEvent) => {
    event.preventDefault();
    const matches = positions.every(
      (position, i) => entered[i]?.trim().toLowerCase() === words[position],
    );
    setMismatch(!matches);
    if (matches) onConfirmed();
  };

  if (step === "show") {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm">
          <FormattedMessage {...messages.instructions} />
        </p>
        <ol
          aria-label={intl.formatMessage(messages.wordsLabel)}
          className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-panel border border-line bg-canvas p-4 font-mono text-sm sm:grid-cols-3"
          data-guide="recovery-words"
        >
          {words.map((word, i) => (
            <li key={i} className="flex gap-2">
              <span aria-hidden className="w-6 text-end text-fg-muted">
                {i + 1}
              </span>
              <span data-guide="recovery-word">{word}</span>
            </li>
          ))}
        </ol>
        <div>
          <Button
            variant="primary"
            onPress={() => setStep("confirm")}
            data-guide="recovery-written"
          >
            <FormattedMessage {...messages.written} />
          </Button>
        </div>
      </div>
    );
  }

  return (
    <Form onSubmit={onConfirm} className="flex flex-col gap-4">
      <p className="text-sm">
        <FormattedMessage {...messages.confirmIntro} />
      </p>
      <div className="flex flex-wrap gap-3">
        {positions.map((position, i) => (
          <TextField
            key={position}
            label={intl.formatMessage(wordLabelMessage, { position: position + 1 })}
            value={entered[i] ?? ""}
            onChange={(value) => {
              setEntered((current) => current.map((old, j) => (j === i ? value : old)));
              setMismatch(false);
            }}
            autoFocus={i === 0}
            autoComplete="off"
            spellCheck="false"
            isRequired
            mono
            className="w-40"
          />
        ))}
      </div>
      <p role="alert" className="text-xs text-error-fg empty:hidden">
        {mismatch ? intl.formatMessage(messages.mismatch) : null}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" isPending={isPending} data-guide="recovery-confirm">
          <FormattedMessage {...messages.confirm} />
        </Button>
        <Button onPress={() => setStep("show")}>
          <FormattedMessage {...messages.back} />
        </Button>
      </div>
    </Form>
  );
}
