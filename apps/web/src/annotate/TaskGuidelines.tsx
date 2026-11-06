/**
 * The workspace's Guidelines panel (spec §12): the written guidance of the tasks on screen, one
 * folding section per task under its name. Only the task open in the task panel is unfolded, and
 * the panel folds the others again whenever another task is opened (in view mode, the first task
 * is). Unfolding a section counts in the process log as that task's guidelines read.
 */
import type { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Manifest, Task } from "@yggdrasil/specs";
import { cn } from "@yggdrasil/ui";
import { ChevronRight } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { defineMessages, FormattedMessage } from "react-intl";
import { GuidelineCards, guidelineItems } from "../guides/GuidelineCards.tsx";
import { logProcess } from "./processLog.ts";

const messages = defineMessages({
  none: { id: "tasks.guidelines.none", defaultMessage: "No guidelines for the tasks on screen." },
});

const opened = (name: unknown) => (typeof name === "string" ? name : "…");

/** Whether a task has guidance to show: its own guideline, or cards for its options or labels. */
export function hasGuidelines(manifest: Manifest, task: Task, registry: PluginRegistry): boolean {
  return (
    manifest.guides?.tasks?.[task.id] !== undefined || guidelineItems(task, registry).length > 0
  );
}

export function TaskGuidelines({
  manifest,
  tasks,
  current,
  registry,
  projectId,
  taskName,
}: {
  manifest: Manifest;
  /** The tasks on screen. */
  tasks: readonly Task[];
  /** The task open in the task panel (annotation mode), whose section is unfolded. */
  current?: string;
  registry: PluginRegistry;
  projectId: string;
  taskName: (task: Task) => string;
}) {
  const shown = tasks.filter((task) => hasGuidelines(manifest, task, registry));
  const first = shown.find((task) => task.id === current)?.id ?? shown[0]?.id;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(first ? [first] : []));
  // Another task opened: its section alone is unfolded, and read.
  useEffect(() => {
    setOpen(new Set(first ? [first] : []));
    if (first) logProcess({ type: "guideline", task: first });
  }, [first]);
  const toggle = (id: string) => {
    const next = new Set(open);
    if (next.has(id)) next.delete(id);
    else {
      next.add(id);
      logProcess({ type: "guideline", task: id });
    }
    setOpen(next);
  };
  if (shown.length === 0) {
    return (
      <p className="text-sm text-fg-muted" data-guide="guidelines-none">
        <FormattedMessage {...messages.none} />
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      {shown.map((task) => (
        <GuidelineSection
          key={task.id}
          task={task}
          name={taskName(task)}
          open={open.has(task.id)}
          onToggle={() => toggle(task.id)}
          manifest={manifest}
          registry={registry}
          projectId={projectId}
        />
      ))}
    </div>
  );
}

function GuidelineSection({
  task,
  name,
  open,
  onToggle,
  manifest,
  registry,
  projectId,
}: {
  task: Task;
  name: string;
  open: boolean;
  onToggle: () => void;
  manifest: Manifest;
  registry: PluginRegistry;
  projectId: string;
}) {
  const id = useId();
  return (
    <section
      className="flex flex-col gap-1.5"
      data-guide="task-guidelines"
      data-task={task.id}
      data-open={open || undefined}
    >
      <h3 className="text-sm font-semibold">
        <button
          type="button"
          className="flex w-full items-center gap-1.5 rounded-control p-1 text-start outline-none hover:bg-subtle focus-visible:focus-ring"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={onToggle}
          data-guide="task-guidelines-toggle"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              "size-4 shrink-0 text-fg-muted transition-transform motion-reduce:transition-none",
              open ? "rotate-90" : "rtl:-scale-x-100",
            )}
          />
          <span className="min-w-0 flex-1 truncate">{name}</span>
        </button>
      </h3>
      {open && (
        <div id={id} className="ps-6">
          <GuidelineCards
            task={task}
            registry={registry}
            guideline={manifest.guides?.tasks?.[task.id]}
            text={opened}
            projectId={projectId}
            bare
          />
        </div>
      )}
    </section>
  );
}
