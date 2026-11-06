/**
 * Demo projects (spec §9): an open project its admins let every demo account view without
 * being a member. A visitor (role `visitor`) reads the project and its images, annotates in
 * this tab's memory only, and may ask to join; the project's admins then invite it as usual.
 */
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Checkbox, CheckboxGroup } from "@yggdrasil/ui";
import { Presentation, UserPlus } from "lucide-react";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { errorMessage } from "../errors.ts";
import { nameOf } from "../upload/StudyAssignment.tsx";
import { isVisitor, type Project, projectQuery, projectsQuery } from "./data.ts";
import { usePublishedManifest } from "./manifest.ts";

const messages = defineMessages({
  badge: { id: "demo.badge", defaultMessage: "Public demo" },
  request: { id: "demo.request", defaultMessage: "Request access" },
  requested: {
    id: "demo.requested",
    defaultMessage: "Access requested. The project's admins will invite you by email.",
  },
  banner: {
    id: "demo.banner",
    defaultMessage:
      "Demo project. What you annotate stays in this tab and is lost when you leave or reload it; nothing is sent to the server.",
  },
  publicTasks: { id: "demo.publicTasks", defaultMessage: "Tasks shown to visitors" },
  publicTasksHelp: {
    id: "demo.publicTasksHelp",
    defaultMessage:
      "Visitors see every annotation of these tasks except drafts, without their authors' names. Processors' outputs are always shown.",
  },
  encryptedName: { id: "demo.encryptedName", defaultMessage: "Encrypted name" },
  choice: {
    id: "demo.choice",
    defaultMessage:
      "Demo project: anyone with a demo account can view its images and try the tasks, without being a member. Their annotations are never stored. Members stay hidden; visitors see processors' outputs and the annotations you publish.",
  },
});

const path = (projectId: string) => ({ params: { path: { project_id: projectId } } });

/** "Public demo", on a demo project's badges. */
export function DemoBadge({ project }: { project: Pick<Project, "demo"> }) {
  if (!project.demo) return null;
  return (
    <Badge tone="info" data-guide="project-demo">
      <Presentation aria-hidden />
      <FormattedMessage {...messages.badge} />
    </Badge>
  );
}

/** A visitor's request to join the project, or the note that it was sent. */
export function JoinRequestButton({ project }: { project: Project }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const send = useMutation({
    mutationFn: async () => {
      unwrap(await api.POST("/v1/projects/{project_id}/join-requests", path(project.id)));
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: projectQuery(project.id).queryKey, exact: true }),
        queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey, exact: true }),
      ]),
  });
  if (!isVisitor(project)) return null;
  if (project.joinRequestedAt) {
    return (
      <p role="status" className="text-sm text-fg-muted" data-guide="project-join-requested">
        <FormattedMessage {...messages.requested} />
      </p>
    );
  }
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        isPending={send.isPending}
        onPress={() => send.mutate()}
        data-guide="project-join-request"
      >
        <UserPlus aria-hidden />
        <FormattedMessage {...messages.request} />
      </Button>
      {send.error && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, send.error)}
        </p>
      )}
    </div>
  );
}

/** The workspace's notice to a visitor: nothing it does is kept, and how to join. */
export function DemoBanner({ project }: { project: Project }) {
  if (!isVisitor(project)) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-info/10 px-3 py-1.5 text-sm"
      data-guide="demo-banner"
    >
      <p className="min-w-0 flex-[1_1_20rem]">
        <FormattedMessage {...messages.banner} />
      </p>
      <JoinRequestButton project={project} />
    </div>
  );
}

/**
 * An open project's admin makes it a demo project, or stops it being one; it applies as it is
 * ticked (`PUT …/demo`).
 */
export function DemoChoice({ project }: { project: Project }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: async (demo: boolean) =>
      unwrap(
        await api.PUT("/v1/projects/{project_id}/demo", { ...path(project.id), body: { demo } }),
      ),
    onSuccess: (updated: Schemas["ProjectOut"]) => {
      queryClient.setQueryData(projectQuery(project.id).queryKey, updated);
      return queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey, exact: true });
    },
  });
  if (!project.open) return null;
  return (
    <div className="flex flex-col items-start gap-1">
      <Checkbox
        isSelected={change.isPending ? change.variables : project.demo}
        isDisabled={change.isPending}
        onChange={(demo) => change.mutate(demo)}
        data-guide="project-demo-choice"
      >
        <FormattedMessage {...messages.choice} />
      </Checkbox>
      {change.error && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, change.error)}
        </p>
      )}
    </div>
  );
}

/**
 * The tasks whose annotations a demo project shows its visitors (`PUT …/public-tasks`), all of
 * them but drafts; it applies as it is ticked. Annotations of other tasks are shown one by one,
 * as an admin publishes them in the task panel.
 */
export function PublicTasksChoice({ project }: { project: Project }) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const manifest = usePublishedManifest(project);
  const change = useMutation({
    mutationFn: async (tasks: string[]) =>
      unwrap(
        await api.PUT("/v1/projects/{project_id}/public-tasks", {
          ...path(project.id),
          body: { tasks },
        }),
      ),
    onSuccess: (updated: Schemas["ProjectOut"]) => {
      queryClient.setQueryData(projectQuery(project.id).queryKey, updated);
    },
  });
  if (!project.open || !project.demo || !manifest || manifest.tasks.length === 0) return null;
  const placeholder = intl.formatMessage(messages.encryptedName);
  return (
    <div className="flex flex-col items-start gap-1">
      <CheckboxGroup
        label={intl.formatMessage(messages.publicTasks)}
        description={intl.formatMessage(messages.publicTasksHelp)}
        value={change.isPending ? change.variables : project.publicTasks}
        isDisabled={change.isPending}
        onChange={(tasks) => change.mutate(tasks)}
        data-guide="project-public-tasks"
      >
        {manifest.tasks.map((task) => (
          <Checkbox key={task.id} value={task.id}>
            {nameOf(task.name, placeholder)}
          </Checkbox>
        ))}
      </CheckboxGroup>
      {change.error && (
        <p role="alert" className="text-sm text-error-fg">
          {errorMessage(intl, change.error)}
        </p>
      )}
    </div>
  );
}

/** Demo accounts waiting to be invited to the project (its admins'). */
export const joinRequestsQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["projects", projectId, "join-requests"],
    queryFn: async () =>
      unwrap(await api.GET("/v1/projects/{project_id}/join-requests", path(projectId))),
  });

export async function dismissJoinRequest(projectId: string, userId: string): Promise<void> {
  unwrap(
    await api.DELETE("/v1/projects/{project_id}/join-requests/{user_id}", {
      params: { path: { project_id: projectId, user_id: userId } },
    }),
  );
}
