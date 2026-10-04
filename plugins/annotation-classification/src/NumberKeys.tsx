import type { KeyboardEvent, ReactNode } from "react";

/** How many options number keys reach: 1–9, then 0 for the tenth. */
const NUMBER_KEYS = 10;

/** The number key that selects option `index`, if any. */
export function numberKey(index: number): string | undefined {
  return index < NUMBER_KEYS ? String((index + 1) % 10) : undefined;
}

export interface NumberKeysProps {
  /** How many options there are; digits beyond them do nothing. */
  count: number;
  /** Picks option `index` (0 for the key 1). */
  onPick: (index: number) => void;
  disabled?: boolean;
  children: ReactNode;
}

/**
 * While focus is inside `children`, digits pick the option with that number (spec §12). Keys
 * with a modifier pass through, so browser and app shortcuts keep working.
 */
export function NumberKeys({ count, onPick, disabled, children }: NumberKeysProps) {
  const onKeyDown = (event: KeyboardEvent) => {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!/^[0-9]$/.test(event.key)) return;
    const index = (Number(event.key) + 9) % 10;
    if (index >= count) return;
    event.preventDefault();
    onPick(index);
  };
  // The controls inside stay fully operable without this shortcut, so the wrapper needs no role.
  // biome-ignore lint/a11y/noStaticElementInteractions: a keyboard shortcut for the group inside
  return <div onKeyDown={onKeyDown}>{children}</div>;
}
