import { useQuery } from "@tanstack/react-query";
import { defineMessages, FormattedMessage } from "react-intl";
import { forgetProjectQuery } from "./trust.ts";

const messages = defineMessages({
  forgotten: {
    id: "project.forgotten",
    defaultMessage:
      "This browser deleted what it kept for this project: its cached index and its copy of the signed history. It keeps only the history's origin and last record, and the newest metadata version it verified per patient, study and series, to check the project against them if it comes back.",
  },
});

/**
 * Shown with a project's 404 (left, removed or deleted): the crypto worker forgets what this
 * browser kept for it, and the page says so when there was something.
 */
export function ProjectForgotten({ projectId }: { projectId: string }) {
  const forgotten = useQuery(forgetProjectQuery(projectId));
  if (!forgotten.data) return null;
  return (
    <p role="status" className="text-sm text-fg-muted" data-guide="project-forgotten">
      <FormattedMessage {...messages.forgotten} />
    </p>
  );
}
