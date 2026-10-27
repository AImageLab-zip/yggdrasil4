/**
 * The workspace's keyboard shortcut registry (spec §12): every shortcut the shell and its plugins
 * offer is registered here, so two can never claim the same keys and the `?` cheat sheet lists them
 * all.
 *
 * Keys are written as modifiers then a key, joined by `+`, in any case: `f`, `?`, `mod+z`,
 * `mod+shift+z`, `alt+1`, `escape`, `arrowup`. `mod` is ⌘ on Apple platforms and Ctrl elsewhere.
 * `shift` goes only with letters and named keys: a shifted character is written as itself (`?`, not
 * `shift+/`), because keyboard layouts disagree on where it lives.
 */

export interface Shortcut {
  /** A stable ID, namespaced by its owner: `shell.focus-mode`, `volume.window-level`. */
  readonly id: string;
  readonly keys: string;
  /** What it does, as the cheat sheet lists it (localized by the owner). */
  readonly label: string;
  /** The cheat-sheet group it is listed under (localized by the owner). */
  readonly group: string;
  /**
   * Runs it. Returning `false` says it had nothing to do (an Escape with nothing to cancel): the
   * key then goes to the fallback for the same keys, if any, and its default action is kept.
   */
  readonly run: (event: KeyboardEvent) => unknown;
  /**
   * A fallback runs only when no other shortcut has the same keys, or when that one had nothing to
   * do: Escape leaves annotation mode once nothing else is left to cancel. Fallbacks conflict only
   * with each other.
   */
  readonly fallback?: boolean;
}

const MODIFIERS = ["mod", "alt", "shift"] as const;
export type Modifier = (typeof MODIFIERS)[number];

/** Keys with a name rather than a character (`KeyboardEvent.key`, lowercased). */
export const NAMED_KEYS = [
  "escape",
  "enter",
  "space",
  "tab",
  "backspace",
  "delete",
  "home",
  "end",
  "pageup",
  "pagedown",
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
] as const;
export type NamedKey = (typeof NAMED_KEYS)[number];

/** A parsed key combination: `{ modifiers: ["mod", "shift"], key: "z" }`. */
export interface KeyCombo {
  readonly modifiers: readonly Modifier[];
  readonly key: string;
}

export class ShortcutConflictError extends Error {
  constructor(
    readonly keys: string,
    readonly existing: string,
    readonly incoming: string,
  ) {
    super(
      existing === incoming
        ? `shortcut ${incoming} is already registered`
        : `${incoming} cannot use ${keys}: ${existing} already does`,
    );
    this.name = "ShortcutConflictError";
  }
}

const isLetter = (key: string) => /^[a-z]$/.test(key);
const isNamed = (key: string): key is NamedKey => (NAMED_KEYS as readonly string[]).includes(key);

/** Parses and canonicalizes `keys` (modifiers in a fixed order); throws on a malformed one. */
export function parseKeys(keys: string): KeyCombo {
  // "+" itself is a key: `+`, `mod++`.
  const lower = keys.toLowerCase();
  const plus = lower.endsWith("+");
  const parts = (plus ? lower.slice(0, -1) : lower).split("+");
  const key = plus ? "+" : (parts.pop() ?? "");
  if (plus && parts.pop() !== "") throw new Error(`invalid shortcut ${keys}`);
  const modifiers = new Set<Modifier>();
  for (const part of parts) {
    if (!(MODIFIERS as readonly string[]).includes(part) || modifiers.has(part as Modifier)) {
      throw new Error(`invalid shortcut ${keys}: unknown or repeated modifier ${part}`);
    }
    modifiers.add(part as Modifier);
  }
  if (!isNamed(key) && [...key].length !== 1) {
    throw new Error(`invalid shortcut ${keys}: ${key} is not a key`);
  }
  if (modifiers.has("shift") && !isLetter(key) && !isNamed(key)) {
    throw new Error(
      `invalid shortcut ${keys}: write the shifted character instead of shift+${key}`,
    );
  }
  return { modifiers: MODIFIERS.filter((m) => modifiers.has(m)), key };
}

const comboString = (combo: KeyCombo) => [...combo.modifiers, combo.key].join("+");

/** The canonical form of `keys`, under which conflicts are detected. */
export function normalizeKeys(keys: string): string {
  return comboString(parseKeys(keys));
}

/** Whether the platform's primary modifier is ⌘ (Apple) rather than Ctrl. */
export function isApplePlatform(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
}

/** The key combination an event typed, or null when it cannot be a shortcut. */
export function eventKeys(event: KeyboardEvent, apple: boolean): string | null {
  // The other platform's modifier (Ctrl on a Mac, the Windows key elsewhere) is never ours.
  if (apple ? event.ctrlKey : event.metaKey) return null;
  let key = event.key === " " ? "space" : event.key.toLowerCase();
  // Alt changes the character on some layouts (⌥1 is "¡" on a Mac): use the physical key.
  if (event.altKey) {
    const physical = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code);
    if (physical) key = (physical[1] ?? physical[2] ?? "").toLowerCase();
  }
  if (!isNamed(key) && [...key].length !== 1) return null;
  const modifiers: Modifier[] = [];
  if (apple ? event.metaKey : event.ctrlKey) modifiers.push("mod");
  if (event.altKey) modifiers.push("alt");
  // A shifted character already says shift: `?` is shift+/ on one layout and not on another.
  if (event.shiftKey && (isLetter(key) || isNamed(key))) modifiers.push("shift");
  return comboString({ modifiers, key });
}

/**
 * `target` as an element, whichever window made it: elements of the pop-out window (`popout.tsx`)
 * belong to that window's realm, so `instanceof HTMLElement` of this one fails for them.
 */
function asElement(target: EventTarget | null): Element | null {
  const node = target as Partial<Node> | null;
  return node?.nodeType === 1 ? (target as Element) : null;
}

/** Whether keys typed here belong to the element (text entry), not to shortcuts. */
function isEditable(target: EventTarget | null): boolean {
  const element = asElement(target) as HTMLElement | null;
  if (!element) return false;
  if (element.isContentEditable) return true;
  const tag = element.tagName.toLowerCase();
  if (tag === "textarea" || tag === "select") return true;
  if (tag === "input") {
    return !["checkbox", "radio", "button", "submit", "reset", "range", "color"].includes(
      (element as HTMLInputElement).type,
    );
  }
  return false;
}

export class ShortcutRegistry {
  private readonly byKeys = new Map<string, Shortcut>();
  private readonly fallbacks = new Map<string, Shortcut>();
  private readonly ids = new Set<string>();
  private snapshot: readonly Shortcut[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(readonly apple = isApplePlatform()) {}

  /**
   * Adds a shortcut and returns the function that removes it. Throws `ShortcutConflictError` when
   * its keys (in canonical form) or its ID are already registered.
   */
  register(shortcut: Shortcut): () => void {
    const keys = normalizeKeys(shortcut.keys);
    const map = shortcut.fallback ? this.fallbacks : this.byKeys;
    const existing = map.get(keys);
    if (existing) throw new ShortcutConflictError(keys, existing.id, shortcut.id);
    if (this.ids.has(shortcut.id)) {
      throw new ShortcutConflictError(keys, shortcut.id, shortcut.id);
    }
    const entry = { ...shortcut, keys };
    map.set(keys, entry);
    this.ids.add(shortcut.id);
    this.changed();
    return () => {
      if (map.get(keys) !== entry) return;
      map.delete(keys);
      this.ids.delete(shortcut.id);
      this.changed();
    };
  }

  /** The shortcut registered for `keys`, if any (else its fallback). */
  get(keys: string): Shortcut | undefined {
    const normal = normalizeKeys(keys);
    return this.byKeys.get(normal) ?? this.fallbacks.get(normal);
  }

  /** Every registered shortcut, keys in canonical form, in registration order. */
  list(): readonly Shortcut[] {
    return this.snapshot;
  }

  /** Calls `listener` whenever a shortcut is added or removed (`useSyncExternalStore`). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Runs the shortcut an event typed and prevents the default action. Keys typed into text
   * fields, inside dialogs (the cheat sheet, the phone layout's sheets), or already handled are
   * left alone. Returns whether one ran.
   */
  handle(event: KeyboardEvent): boolean {
    if (event.defaultPrevented || event.isComposing || isEditable(event.target)) return false;
    if (asElement(event.target)?.closest('[role="dialog"], [role="alertdialog"]')) return false;
    const keys = eventKeys(event, this.apple);
    if (!keys) return false;
    for (const shortcut of [this.byKeys.get(keys), this.fallbacks.get(keys)]) {
      if (!shortcut || shortcut.run(event) === false) continue;
      event.preventDefault();
      return true;
    }
    return false;
  }

  private changed(): void {
    this.snapshot = [...this.byKeys.values(), ...this.fallbacks.values()];
    for (const listener of this.listeners) listener();
  }
}
