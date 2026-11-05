/**
 * Annotation mode's task switcher (spec §12): the task panel shows one task at a time, each drawn
 * task (shapes, masks) on its own and a section's form questions together, picked at the top of
 * the panel. The footer shows how many are done and moves to the next task, then, after the last,
 * to the next item.
 */
import { Button, ProgressBar, Select, SelectItem } from "@yggdrasil/ui";
import { ArrowRight, Check } from "lucide-react";
import type { ReactNode } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import type { TaskStatus } from "./AnnotateSection.tsx";
import { giveKeysBack } from "./focus.ts";
import type { SectionLevel } from "./tasks.ts";

const messages = defineMessages({
  questions: { id: "tasks.page.questions", defaultMessage: "Questions" },
  nextTask: { id: "tasks.page.next", defaultMessage: "Next task" },
  done: { id: "tasks.page.done", defaultMessage: "Tasks done" },
  required: { id: "tasks.page.required", defaultMessage: "required" },
});
const pageOf = defineMessage<{ n: number; total: number }>({
  id: "tasks.page.of",
  defaultMessage: "Task {n} of {total}",
});
const questionsOf = defineMessage<{ level: string }>({
  id: "tasks.page.questionsOf",
  defaultMessage: "Questions · {level}",
});
const doneOf = defineMessage<{ done: number; total: number }>({
  id: "tasks.page.doneOf",
  defaultMessage: "{done} of {total}",
});

/** One page of the switcher: a drawn task, or a section's questions. */
export interface TaskPage {
  readonly id: string;
  /**
   * What the page is whatever image is open: its task, or its level's questions. The panel keeps
   * this while the reader moves between a series' images.
   */
  readonly kind: string;
  /** The keys of the tasks it shows. */
  readonly keys: readonly string[];
  /** The task of a drawn task's page. */
  readonly taskId?: string;
  readonly name: string;
  readonly required: boolean;
  readonly done: boolean;
}

/** A section of the open item, in panel order, with what it reported (`AnnotateSection`). */
export interface ReportedSection {
  readonly key: string;
  readonly level: SectionLevel;
  readonly tasks: readonly TaskStatus[] | undefined;
}

/**
 * The switcher's pages, in panel order: each drawn task alone, then each section's questions
 * together. A page is done when its required tasks are, or, with none required, any one is.
 */
export function taskPages(
  sections: readonly ReportedSection[],
  name: (task: TaskStatus) => string,
  questions: (level: SectionLevel | null) => string,
): TaskPage[] {
  const pages: TaskPage[] = [];
  const asked = sections.filter(({ tasks }) => tasks?.some(({ drawing }) => !drawing));
  for (const section of sections) {
    const tasks = section.tasks ?? [];
    for (const task of tasks.filter(({ drawing }) => drawing)) {
      pages.push({
        id: task.key,
        kind: task.task.id,
        keys: [task.key],
        taskId: task.task.id,
        name: name(task),
        required: task.required,
        done: task.done,
      });
    }
    const form = tasks.filter(({ drawing }) => !drawing);
    if (form.length === 0) continue;
    const required = form.filter((task) => task.required);
    pages.push({
      id: `questions|${section.key}`,
      kind: `questions|${section.level}`,
      keys: form.map(({ key }) => key),
      name: questions(asked.length > 1 ? section.level : null),
      required: required.length > 0,
      done:
        required.length > 0 ? required.every(({ done }) => done) : form.some(({ done }) => done),
    });
  }
  return pages;
}

/** The questions page's name: with the level when several sections have questions. */
export function useQuestionsName(): (level: SectionLevel | null, levelName: string) => string {
  const intl = useIntl();
  return (level, levelName) =>
    level === null
      ? intl.formatMessage(messages.questions)
      : intl.formatMessage(questionsOf, { level: levelName });
}

export function TaskSwitcher({
  pages,
  current,
  onChange,
}: {
  pages: readonly TaskPage[];
  current: TaskPage;
  onChange: (id: string) => void;
}) {
  const intl = useIntl();
  const n = pages.indexOf(current) + 1;
  return (
    <Select
      label={intl.formatMessage(pageOf, { n, total: pages.length })}
      selectedKey={current.id}
      onSelectionChange={(key) => {
        if (key === null) return;
        onChange(String(key));
        // Give the workspace its keys back (the slices' arrows, the tools', the number keys), once
        // the list has closed and put the focus back on its button.
        giveKeysBack();
      }}
      isDisabled={pages.length < 2}
      data-guide="task-switcher"
    >
      {pages.map((page) => (
        // One tick per row, the done one: the list leaves out its own selection tick.
        <SelectItem
          key={page.id}
          id={page.id}
          textValue={page.name}
          hideCheck
          data-guide="task-page"
        >
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="truncate">{page.name}</span>
            {page.required && (
              <span className="text-error-fg">
                <span aria-hidden>*</span>
                <span className="sr-only">{intl.formatMessage(messages.required)}</span>
              </span>
            )}
            {page.done && <Check aria-hidden className="ms-auto size-4 text-ok-fg" />}
          </span>
        </SelectItem>
      ))}
    </Select>
  );
}

/**
 * The panel's last row: the tasks done, and the way on: the next task, or, on the last one, the
 * next item (`nextItem`, mounted throughout for its key).
 */
export function TaskFooter({
  pages,
  current,
  onNext,
  nextItem,
}: {
  pages: readonly TaskPage[];
  current: TaskPage | undefined;
  onNext: (id: string) => void;
  nextItem: (hidden: boolean) => ReactNode;
}) {
  const intl = useIntl();
  const done = pages.filter((page) => page.done).length;
  const after = current ? pages[pages.indexOf(current) + 1] : undefined;
  return (
    <footer
      className="sticky bottom-0 -mx-3 mt-auto -mb-3 flex items-center gap-3 border-t border-line bg-surface p-3"
      data-guide="task-footer"
    >
      {pages.length > 0 && (
        <div className="flex min-w-0 items-center gap-2" data-guide="task-progress">
          <ProgressBar
            aria-label={intl.formatMessage(messages.done)}
            value={done}
            maxValue={pages.length}
            valueLabel={intl.formatMessage(doneOf, { done, total: pages.length })}
            className="w-20"
          />
          <span className="font-mono text-xs text-fg-muted" aria-hidden>
            {done}/{pages.length}
          </span>
        </div>
      )}
      <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
        {after && (
          <Button variant="primary" onPress={() => onNext(after.id)} data-guide="next-task">
            <FormattedMessage {...messages.nextTask} />
            <ArrowRight aria-hidden />
          </Button>
        )}
        {nextItem(after !== undefined)}
      </div>
    </footer>
  );
}
