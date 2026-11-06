/**
 * The workspace's Guidelines panel (spec §12): the written guidance of the tasks on screen, the
 * current one first, each under its name. Opening it counts in the process log as the
 * guidelines read.
 */
import type { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Manifest, Task } from "@yggdrasil/specs";
import { useEffect } from "react";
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
  registry,
  projectId,
  taskName,
}: {
  manifest: Manifest;
  /** The tasks on screen, the current one first. */
  tasks: readonly Task[];
  registry: PluginRegistry;
  projectId: string;
  taskName: (task: Task) => string;
}) {
  const shown = tasks.filter((task) => hasGuidelines(manifest, task, registry));
  const ids = shown.map((task) => task.id).join("|");
  useEffect(() => {
    for (const task of shown) logProcess({ type: "guideline", task: task.id });
  }, [ids]);
  if (shown.length === 0) {
    return (
      <p className="text-sm text-fg-muted" data-guide="guidelines-none">
        <FormattedMessage {...messages.none} />
      </p>
    );
  }
  return shown.map((task) => (
    <section key={task.id} className="flex flex-col gap-1.5" data-guide="task-guidelines">
      <h3 className="text-sm font-semibold">{taskName(task)}</h3>
      <GuidelineCards
        task={task}
        registry={registry}
        guideline={manifest.guides?.tasks?.[task.id]}
        text={opened}
        projectId={projectId}
        bare
      />
    </section>
  ));
}
