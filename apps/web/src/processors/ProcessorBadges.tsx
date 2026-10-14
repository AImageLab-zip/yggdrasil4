/** Processor access badges; full-project access is shown to every member (spec §8). */
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@yggdrasil/ui";
import { Cpu } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage } from "react-intl";
import type { Project } from "../projects/data.ts";
import { fullProjectProcessors, processorsQuery } from "./api.ts";
import { useRegisteredNames } from "./names.tsx";

const messages = defineMessages({
  perJob: { id: "processors.access.perJob", defaultMessage: "Per-job access" },
  fullProject: { id: "processors.access.fullProject", defaultMessage: "Full project access" },
});

const fullMessage = defineMessage<{ name: string }>({
  id: "processors.access.fullProjectNamed",
  defaultMessage: "Processor with full project access: {name}",
});

export function AccessBadge({ access }: { access: "per-job" | "full-project" }) {
  return (
    <Badge tone={access === "full-project" ? "warn" : "neutral"} data-guide="processor-access">
      <FormattedMessage {...(access === "full-project" ? messages.fullProject : messages.perJob)} />
    </Badge>
  );
}

/** One badge per active processor holding the project key, for every member to see. */
export function FullAccessBadges({ project }: { project: Project }) {
  const keyed = project.status !== "shell";
  const processors = useQuery({ ...processorsQuery(project.id), enabled: keyed });
  const nameOf = useRegisteredNames(project.id, keyed);
  return fullProjectProcessors(processors.data ?? []).map((processor) => (
    <Badge key={processor.id} tone="warn" data-guide="project-full-access">
      <Cpu aria-hidden />
      <FormattedMessage {...fullMessage} values={{ name: nameOf(processor) }} />
    </Badge>
  ));
}
