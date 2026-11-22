/**
 * Undo for the wizard's removals: a card's trash button removes its item at once (no dialog), and
 * the toast that follows offers Undo, which puts back the draft text from before the removal. The
 * setup page provides the draft; cards outside it remove without the toast.
 */
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { defineMessage, defineMessages, useIntl } from "react-intl";
import { toasts } from "../toasts.ts";

interface Draft {
  readonly text: string;
  readonly setText: (text: string) => void;
}

const DraftContext = createContext<Draft | null>(null);

export function RemovalUndo({ text, setText, children }: Draft & { children: ReactNode }) {
  const value = useMemo(() => ({ text, setText }), [text, setText]);
  return <DraftContext.Provider value={value}>{children}</DraftContext.Provider>;
}

const messages = defineMessages({
  undo: { id: "wizard.removed.undo", defaultMessage: "Undo" },
});

const removedMessage = defineMessage<{ name: string }>({
  id: "wizard.removed",
  defaultMessage: "{name} removed",
});

/** Wraps a removal so it offers Undo; `name` is what the toast says was removed. */
export function useUndoableRemoval(): (name: string, remove: () => void) => void {
  const draft = useContext(DraftContext);
  const intl = useIntl();
  return (name, remove) => {
    const before = draft?.text;
    remove();
    if (!draft || before === undefined) return;
    toasts.add(
      {
        title: intl.formatMessage(removedMessage, { name }),
        tone: "neutral",
        action: { label: intl.formatMessage(messages.undo), onAction: () => draft.setText(before) },
      },
      { timeout: 10000 },
    );
  };
}
