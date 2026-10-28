/**
 * AI tools for visitors of a demo project (spec §9): none. An interactive processor's session is
 * a job the operator pays for, so a visitor's smart segment and dictation stay on screen, looking
 * as they do for members, and using one only says "Visitors cannot use AI tools": no job, no
 * session, no request. A visitor lists no processors, so the tools it sees come from the manifest
 * alone: the tasks its interactive entries bind outputs to.
 */
import type { Manifest } from "@yggdrasil/specs";
import { defineMessage, type IntlShape } from "react-intl";
import { toasts } from "../toasts.ts";

export const refusedMessage = defineMessage({
  id: "aiTools.visitors",
  defaultMessage: "Visitors cannot use AI tools",
});

/** The tasks the manifest binds an interactive processor's outputs to. */
export function interactiveTasks(manifest: Manifest | undefined): ReadonlySet<string> {
  const tasks = new Set<string>();
  for (const entry of manifest?.processors ?? []) {
    if (entry.trigger !== "interactive") continue;
    for (const binding of entry.outputs ?? []) {
      if (binding.task !== undefined) tasks.add(binding.task);
    }
  }
  return tasks;
}

/** Tells a visitor that AI tools are not theirs to use. */
export function refuseVisitor(intl: IntlShape): void {
  toasts.add({ title: intl.formatMessage(refusedMessage), tone: "info" }, { timeout: 6000 });
}
