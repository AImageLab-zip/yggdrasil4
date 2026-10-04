import { Button, Dialog, Kbd, Modal } from "@yggdrasil/ui";
import { Fragment } from "react";
import { defineMessages, FormattedMessage, type IntlShape, useIntl } from "react-intl";
import { useShell, useShortcutList } from "./context.ts";
import { type NamedKey, parseKeys, type Shortcut } from "./shortcuts.ts";

const messages = defineMessages({
  title: { id: "viewerShell.cheatSheet.title", defaultMessage: "Keyboard shortcuts" },
  close: { id: "viewerShell.cheatSheet.close", defaultMessage: "Close" },
  none: { id: "viewerShell.cheatSheet.none", defaultMessage: "No shortcuts." },
  plus: { id: "viewerShell.cheatSheet.plus", defaultMessage: "+" },
  ctrl: { id: "viewerShell.key.ctrl", defaultMessage: "Ctrl" },
  cmd: { id: "viewerShell.key.cmd", defaultMessage: "⌘" },
  alt: { id: "viewerShell.key.alt", defaultMessage: "Alt" },
  option: { id: "viewerShell.key.option", defaultMessage: "⌥" },
  shift: { id: "viewerShell.key.shift", defaultMessage: "Shift" },
});

const named = defineMessages<NamedKey>({
  escape: { id: "viewerShell.key.escape", defaultMessage: "Esc" },
  enter: { id: "viewerShell.key.enter", defaultMessage: "Enter" },
  space: { id: "viewerShell.key.space", defaultMessage: "Space" },
  tab: { id: "viewerShell.key.tab", defaultMessage: "Tab" },
  backspace: { id: "viewerShell.key.backspace", defaultMessage: "Backspace" },
  delete: { id: "viewerShell.key.delete", defaultMessage: "Delete" },
  home: { id: "viewerShell.key.home", defaultMessage: "Home" },
  end: { id: "viewerShell.key.end", defaultMessage: "End" },
  pageup: { id: "viewerShell.key.pageUp", defaultMessage: "Page Up" },
  pagedown: { id: "viewerShell.key.pageDown", defaultMessage: "Page Down" },
  arrowup: { id: "viewerShell.key.arrowUp", defaultMessage: "↑" },
  arrowdown: { id: "viewerShell.key.arrowDown", defaultMessage: "↓" },
  arrowleft: { id: "viewerShell.key.arrowLeft", defaultMessage: "←" },
  arrowright: { id: "viewerShell.key.arrowRight", defaultMessage: "→" },
});

/** The keys of a shortcut as the platform names them: `["Ctrl", "Shift", "Z"]`. */
export function keyLabels(intl: IntlShape, keys: string, apple: boolean): string[] {
  const { modifiers, key } = parseKeys(keys);
  const modifierNames = {
    mod: apple ? messages.cmd : messages.ctrl,
    alt: apple ? messages.option : messages.alt,
    shift: messages.shift,
  };
  const keyName = key in named ? intl.formatMessage(named[key as NamedKey]) : key.toUpperCase();
  return [...modifiers.map((m) => intl.formatMessage(modifierNames[m])), keyName];
}

function groups(shortcuts: readonly Shortcut[]): [string, Shortcut[]][] {
  const byGroup = new Map<string, Shortcut[]>();
  for (const shortcut of shortcuts) {
    byGroup.set(shortcut.group, [...(byGroup.get(shortcut.group) ?? []), shortcut]);
  }
  return [...byGroup];
}

/** The `?` cheat sheet: every registered shortcut, by group, in registration order. */
export function CheatSheet({
  isOpen,
  onOpenChange,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const intl = useIntl();
  const { shortcuts } = useShell();
  const list = useShortcutList();
  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable
      className="max-w-lg"
      data-guide="shortcut-cheat-sheet"
    >
      <Dialog title={intl.formatMessage(messages.title)}>
        {({ close }) => (
          <>
            {list.length === 0 && (
              <p className="text-sm text-fg-muted">
                <FormattedMessage {...messages.none} />
              </p>
            )}
            {/* A long list scrolls; keyboard users scroll it once it has the focus. */}
            <section
              aria-label={intl.formatMessage(messages.title)}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable.
              tabIndex={0}
              className="flex max-h-[60dvh] flex-col gap-4 overflow-auto rounded-control outline-none focus-visible:focus-ring"
            >
              {groups(list).map(([group, items]) => (
                <section key={group} className="flex flex-col gap-1.5">
                  <h3 className="text-xs font-semibold text-fg-muted">{group}</h3>
                  <dl className="flex flex-col gap-1">
                    {items.map((shortcut) => (
                      <div
                        key={shortcut.id}
                        className="flex items-center justify-between gap-4 text-sm"
                        data-guide={`shortcut-${shortcut.id}`}
                      >
                        <dt>{shortcut.label}</dt>
                        <dd className="flex shrink-0 items-center gap-1 text-xs text-fg-muted">
                          {keyLabels(intl, shortcut.keys, shortcuts.apple).map((label, i) => (
                            <Fragment key={label}>
                              {i > 0 && <FormattedMessage {...messages.plus} />}
                              <Kbd>{label}</Kbd>
                            </Fragment>
                          ))}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </section>
            <div className="flex justify-end">
              <Button onPress={close}>
                <FormattedMessage {...messages.close} />
              </Button>
            </div>
          </>
        )}
      </Dialog>
    </Modal>
  );
}
