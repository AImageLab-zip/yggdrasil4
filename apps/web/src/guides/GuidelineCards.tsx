/**
 * A task's written guidance (spec §12): the task's guideline and a card per option, level or label
 * that has one, with the label's colour. Text only; example images come in Phase 2.
 */
import type { GuidelineItem, PluginRegistry, TextLookup } from "@yggdrasil/plugin-api";
import type { Task, Text } from "@yggdrasil/specs";
import { Button } from "@yggdrasil/ui";
import { BookOpen, ChevronDown, ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { defineMessage, FormattedMessage, useIntl } from "react-intl";

const toggleMessage = defineMessage<{ count: number }>({
  id: "guidelines.toggle",
  defaultMessage: "{count, plural, one {Guideline} other {Guidelines ({count})}}",
});

const taskMessage = defineMessage({ id: "guidelines.task", defaultMessage: "This task" });

/** The items of a task's config that carry a guideline, with the text to show. */
export function guidelineItems(
  task: Pick<Task, "type" | "config">,
  registry: PluginRegistry,
): readonly (GuidelineItem & { guideline: Text })[] {
  const type = registry.annotationType(task.type);
  let items: readonly GuidelineItem[] = [];
  try {
    items = type?.guidelines?.items(task.config) ?? [];
  } catch {
    // A config the type cannot read (a draft in the wizard) has no cards yet.
  }
  return items.filter((item): item is GuidelineItem & { guideline: Text } => !!item.guideline);
}

export interface GuidelineCardsProps {
  task: Pick<Task, "id" | "type" | "config">;
  registry: PluginRegistry;
  /** The task's own guideline (`guides.tasks[id]`). */
  guideline?: Text;
  text: TextLookup;
  /** Shown from the start, as in the wizard's preview; collapsed by default. */
  defaultOpen?: boolean;
}

export function GuidelineCards({
  task,
  registry,
  guideline,
  text,
  defaultOpen = false,
}: GuidelineCardsProps) {
  const intl = useIntl();
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  const items = guidelineItems(task, registry);
  const own = guideline === undefined ? "" : text(guideline).trim();
  const count = items.length + (own ? 1 : 0);
  if (count === 0) return null;
  return (
    <div className="flex flex-col gap-1.5" data-guide="guidelines">
      <Button
        variant="ghost"
        className="self-start"
        aria-expanded={open}
        aria-controls={id}
        onPress={() => setOpen((value) => !value)}
        data-guide="guidelines-toggle"
      >
        {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        <BookOpen aria-hidden />
        {intl.formatMessage(toggleMessage, { count })}
      </Button>
      {open && (
        <ul id={id} className="flex flex-col gap-1.5" data-guide="guideline-cards">
          {own && (
            <li
              className="rounded-control border border-line bg-subtle p-2 text-sm"
              data-guide="guideline-task"
            >
              <p className="text-xs font-medium text-fg-muted">
                <FormattedMessage {...taskMessage} />
              </p>
              <p className="whitespace-pre-line">{own}</p>
            </li>
          )}
          {items.map((item) => (
            <li
              key={item.id}
              className="flex flex-col gap-0.5 rounded-control border border-line bg-subtle p-2 text-sm"
              data-guide={`guideline-${item.id}`}
            >
              <p className="flex items-center gap-1.5 text-xs font-medium">
                {item.color && (
                  <span
                    aria-hidden
                    className="size-3 shrink-0 rounded-full border border-line-strong"
                    style={{ backgroundColor: item.color }}
                  />
                )}
                {text(item.name) || item.id}
              </p>
              <p className="whitespace-pre-line">{text(item.guideline)}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
