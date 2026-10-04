import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { defineMessage, defineMessages, FormattedMessage } from "react-intl";
import { projectQuery } from "../projects/data.ts";

const route = getRouteApi("/app/keys/projects/$projectId/setup");

const messages = defineMessages({
  unavailable: {
    id: "projectSetup.unavailable",
    defaultMessage: "The project setup wizard is not available in this version yet.",
  },
  back: { id: "projectSetup.back", defaultMessage: "Back to the project" },
});

const titleMessage = defineMessage<{ title: string }>({
  id: "projectSetup.title",
  defaultMessage: "Set up {title}",
});

/** Entry point of the project setup wizard (WP-15 replaces this page). */
export function ProjectSetupPage() {
  const { projectId } = route.useParams();
  const project = useQuery(projectQuery(projectId));
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-2">
      <h1 className="text-2xl font-semibold">
        <FormattedMessage {...titleMessage} values={{ title: project.data?.title ?? "" }} />
      </h1>
      <p className="text-sm text-fg-muted">
        <FormattedMessage {...messages.unavailable} />
      </p>
      <Link
        to="/projects/$projectId"
        params={{ projectId }}
        className="self-start rounded-control text-sm text-ash-600 underline outline-none focus-visible:focus-ring"
      >
        <FormattedMessage {...messages.back} />
      </Link>
    </div>
  );
}
