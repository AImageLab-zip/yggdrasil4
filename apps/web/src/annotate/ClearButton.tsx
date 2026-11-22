/**
 * Clearing the reader's work on the item (spec §12): a task's mask or shapes, or one label of a
 * mask. It asks first; the change is one undo step, like a stroke.
 */
import { Button, Dialog, Modal } from "@yggdrasil/ui";
import { ToolAction } from "@yggdrasil/viewer-shell";
import { Eraser } from "lucide-react";
import { useState } from "react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";

const messages = defineMessages({
  keep: { id: "tasks.clear.keep", defaultMessage: "Keep" },
  clear: { id: "tasks.clear.confirm", defaultMessage: "Clear" },
});

export interface ClearButtonProps {
  /** What it clears, as a question's title: "Clear Lower Jawbone?". */
  title: string;
  /** Its button's name, or its text with `text`. */
  label: string;
  /** What clearing removes, said in the question. */
  description: string;
  onClear: () => void;
  isDisabled?: boolean;
  /** A text button (the task's), else an icon (a label's row). */
  text?: boolean;
  "data-guide"?: string;
}

export function ClearButton({
  title,
  label,
  description,
  onClear,
  isDisabled,
  text = false,
  "data-guide": guide,
}: ClearButtonProps) {
  const intl = useIntl();
  const [asking, setAsking] = useState(false);
  return (
    <>
      {text ? (
        <Button
          variant="ghost"
          className="self-start"
          isDisabled={isDisabled}
          onPress={() => setAsking(true)}
          data-guide={guide}
        >
          <Eraser aria-hidden />
          {label}
        </Button>
      ) : (
        <ToolAction
          icon={Eraser}
          label={label}
          placement="start"
          className="size-6.5 data-hovered:text-error-fg [&_svg]:size-3.5"
          isDisabled={isDisabled}
          onPress={() => setAsking(true)}
          {...(guide && { "data-guide": guide })}
        />
      )}
      {asking && (
        <Modal isOpen onOpenChange={(open) => !open && setAsking(false)}>
          <Dialog title={title} role="alertdialog">
            <p className="text-sm">{description}</p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onPress={() => setAsking(false)}>
                <FormattedMessage {...messages.keep} />
              </Button>
              <Button
                variant="danger"
                autoFocus
                onPress={() => {
                  setAsking(false);
                  onClear();
                }}
                data-guide={guide && `${guide}-confirm`}
              >
                {intl.formatMessage(messages.clear)}
              </Button>
            </div>
          </Dialog>
        </Modal>
      )}
    </>
  );
}
