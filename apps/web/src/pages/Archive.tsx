/**
 * A project's archive (WP-95): the annotations and clinical form answers that manifest edits
 * archived instead of migrating them. They are no longer live (no task panel, progress or queue
 * counts them) but stay readable here, decrypted in this browser, and exportable (the Export
 * page's "archived" choice). Names come from the current manifest, the only version the verified
 * log vouches for (G2-M7): what it no longer defines (a removed label, task or field) shows its
 * ID, and each annotation names the version its task ref was made under.
 */
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import type { AnnotationTypePlugin } from "@yggdrasil/plugin-api";
import type { Name } from "@yggdrasil/specs";
import { Cell, Column, Row, Table, TableBody, TableHeader } from "@yggdrasil/ui";
import { ArrowLeft } from "lucide-react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { type Annotation, openAnnotations, taskIdOf } from "../annotate/api.ts";
import { ApiError, api, type Schemas, unwrap } from "../api/client.ts";
import { KEYED } from "../crypto/keys.ts";
import { projectIndexQuery } from "../data/sync.ts";
import { errorMessage } from "../errors.ts";
import { usePageGuide } from "../guides/GuideContext.tsx";
import { TOURS } from "../guides/tours.ts";
import { registry } from "../plugins.ts";
import { projectKeysQuery, projectQuery } from "../projects/data.ts";
import { usePublishedManifest } from "../projects/manifest.ts";
import { membersQuery } from "../projects/members.ts";
import { ProjectBadges } from "../projects/ProjectBadges.tsx";
import { ProjectForgotten } from "../projects/ProjectForgotten.tsx";
import { NotFoundInLayout } from "../shell/RouteStates.tsx";
import { configItems } from "../wizard/diff.ts";

const route = getRouteApi("/app/keys/projects/$projectId/archive");

const messages = defineMessages({
  back: { id: "archive.back", defaultMessage: "Back to the project" },
  title: { id: "archive.title", defaultMessage: "Archive" },
  intro: {
    id: "archive.intro",
    defaultMessage:
      "Annotations and clinical form answers that manifest edits archived instead of migrating them. They no longer count anywhere, but stay readable here and exportable. Decrypted in this browser.",
  },
  loading: { id: "archive.loading", defaultMessage: "Loading the archive…" },
  annotations: { id: "archive.annotations", defaultMessage: "Archived annotations" },
  answers: { id: "archive.answers", defaultMessage: "Archived clinical form answers" },
  noAnnotations: { id: "archive.noAnnotations", defaultMessage: "No archived annotations." },
  noAnswers: { id: "archive.noAnswers", defaultMessage: "No archived answers." },
  patient: { id: "archive.patient", defaultMessage: "Patient" },
  task: { id: "archive.task", defaultMessage: "Task" },
  field: { id: "archive.field", defaultMessage: "Field" },
  reader: { id: "archive.reader", defaultMessage: "Reader" },
  status: { id: "archive.status", defaultMessage: "Status" },
  answer: { id: "archive.answer", defaultMessage: "Answer" },
  archived: { id: "archive.archived", defaultMessage: "Archived" },
  unreadable: { id: "archive.unreadable", defaultMessage: "Could not be read" },
});

const statusMessage = defineMessage<{ status: string }>({
  id: "archive.statusValue",
  defaultMessage:
    "{status, select, draft {Draft} submitted {Submitted} accepted {Accepted} rejected {Rejected} proposal {Proposal} other {{status}}}",
});

const versionMessage = defineMessage<{ version: number }>({
  id: "archive.version",
  defaultMessage: "By version {version}",
});

const taskMessage = defineMessage<{ name: string; version: number }>({
  id: "archive.taskVersion",
  defaultMessage: "{name} (version {version})",
});

async function archivedAnnotations(projectId: string): Promise<Annotation[]> {
  const rows: Annotation[] = [];
  let cursor: string | null = null;
  do {
    const page: Schemas["AnnotationPage"] = unwrap(
      await api.GET("/v1/projects/{project_id}/annotations", {
        params: {
          path: { project_id: projectId },
          query: { archived: true, limit: 1000, ...(cursor && { cursor }) },
        },
      }),
    );
    rows.push(...page.items.filter((row) => row.archived));
    cursor = page.next;
  } while (cursor);
  return rows;
}

const versionOf = (task: string) => Number(task.split("@")[1] ?? 0);

/** A short reading of `body`: the names of the IDs it uses, else its value or text. */
function describe(
  plugin: AnnotationTypePlugin | undefined,
  body: unknown,
  config: unknown,
  text: (name: Name) => string,
): string {
  const checked = plugin?.body.validate(body);
  if (checked?.ok && plugin?.references) {
    const items = configItems(config);
    return plugin.references
      .used(checked.value)
      .map((id) => {
        const name = items.get(id)?.name as Name | undefined;
        return name === undefined ? id : `${text(name)} (${id})`;
      })
      .join(", ");
  }
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    for (const key of ["value", "text", "choice", "level"]) {
      if (typeof record[key] === "string" || typeof record[key] === "number") {
        return String(record[key]);
      }
    }
  }
  const json = JSON.stringify(body);
  return json.length > 120 ? `${json.slice(0, 119)}…` : json;
}

type Holder = { id: string; name?: Name; type?: string; config?: unknown };

function Page({ projectId }: { projectId: string }) {
  const intl = useIntl();
  const project = useQuery(projectQuery(projectId));
  const keys = useQuery(projectKeysQuery(projectId));
  const members = useQuery(membersQuery(projectId));
  const index = useQuery({ ...projectIndexQuery(projectId), enabled: keys.data !== undefined });
  const archived = useQuery({
    queryKey: [...KEYED, projectId, "archive", "annotations"],
    queryFn: async ({ client }) => {
      await client.ensureQueryData(projectKeysQuery(projectId));
      return openAnnotations(projectId, await archivedAnnotations(projectId));
    },
    enabled: keys.data !== undefined,
  });
  const answers = [...(index.data?.patients.values() ?? [])].flatMap((patient) =>
    (patient.meta.archivedForm ?? []).map((answer, n) => ({
      id: `${patient.id}:${n}`,
      patient,
      answer,
    })),
  );
  const manifest = usePublishedManifest(project.data);
  const text = (name: Name) => (typeof name === "string" ? name : "…");

  if (project.error instanceof ApiError && project.error.status === 404) {
    return (
      <>
        <NotFoundInLayout />
        <ProjectForgotten projectId={projectId} />
      </>
    );
  }
  const error = project.error ?? archived.error ?? index.error;
  if (error) {
    return (
      <p role="alert" className="text-sm text-error-fg">
        {errorMessage(intl, error)}
      </p>
    );
  }
  if (!project.data) {
    return (
      <p role="status" className="text-sm text-fg-muted">
        <FormattedMessage {...messages.loading} />
      </p>
    );
  }
  if (!project.data.membership?.permissions.includes("data.read")) return <NotFoundInLayout />;
  const ready = archived.data && index.data && manifest;
  const holderOf = (kind: "task" | "field", id: string): Holder | undefined => {
    const list = kind === "task" ? manifest?.tasks : manifest?.structure?.clinicalForm;
    return (list as Holder[] | undefined)?.find((item) => item.id === id);
  };
  const emails = new Map((members.data ?? []).map((m) => [m.userId, m.email]));
  const pseudonym = (patientId: string) =>
    index.data?.patients.get(patientId)?.meta.pseudonym ?? patientId.slice(0, 8);
  const when = (at: string) => intl.formatDate(at, { dateStyle: "medium", timeStyle: "short" });

  return (
    <>
      <header className="flex flex-col gap-1.5" data-guide="archive-page">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage {...messages.title} />
          <span className="text-fg-muted"> · {project.data.title}</span>
        </h1>
        <ProjectBadges project={project.data} />
        <p className="text-sm text-fg-muted">
          <FormattedMessage {...messages.intro} />
        </p>
      </header>
      {!ready ? (
        <p role="status" className="text-sm text-fg-muted">
          <FormattedMessage {...messages.loading} />
        </p>
      ) : (
        <>
          <section className="flex flex-col gap-2" data-guide="archive-annotations">
            <h2 className="text-lg font-semibold">
              <FormattedMessage {...messages.annotations} />
            </h2>
            <Table aria-label={intl.formatMessage(messages.annotations)}>
              <TableHeader>
                <Column isRowHeader>{intl.formatMessage(messages.patient)}</Column>
                <Column>{intl.formatMessage(messages.task)}</Column>
                <Column>{intl.formatMessage(messages.reader)}</Column>
                <Column>{intl.formatMessage(messages.status)}</Column>
                <Column>{intl.formatMessage(messages.answer)}</Column>
                <Column>{intl.formatMessage(messages.archived)}</Column>
              </TableHeader>
              <TableBody
                items={archived.data.map((opened) => ({ ...opened, id: opened.row.id }))}
                renderEmptyState={() => intl.formatMessage(messages.noAnnotations)}
              >
                {({ row, body, error: unreadable }) => {
                  const version = versionOf(row.task);
                  const taskId = taskIdOf(row.task);
                  const task = holderOf("task", taskId);
                  const { actor } = row.provenance;
                  return (
                    <Row id={row.id}>
                      <Cell>{pseudonym(row.patientId)}</Cell>
                      <Cell>
                        {intl.formatMessage(taskMessage, {
                          name: task?.name === undefined ? taskId : text(task.name),
                          version,
                        })}
                      </Cell>
                      <Cell>
                        {actor.kind === "user" ? (emails.get(actor.id) ?? actor.id) : actor.id}
                      </Cell>
                      <Cell>{intl.formatMessage(statusMessage, { status: row.status })}</Cell>
                      <Cell>
                        {unreadable
                          ? intl.formatMessage(messages.unreadable)
                          : describe(registry.annotationType(row.type), body, task?.config, text)}
                      </Cell>
                      <Cell className="whitespace-nowrap">
                        {row.archived && (
                          <span title={when(row.archived.at)}>
                            {intl.formatMessage(versionMessage, {
                              version: row.archived.manifestVersion,
                            })}
                          </span>
                        )}
                      </Cell>
                    </Row>
                  );
                }}
              </TableBody>
            </Table>
          </section>
          <section className="flex flex-col gap-2" data-guide="archive-answers">
            <h2 className="text-lg font-semibold">
              <FormattedMessage {...messages.answers} />
            </h2>
            <Table aria-label={intl.formatMessage(messages.answers)}>
              <TableHeader>
                <Column isRowHeader>{intl.formatMessage(messages.patient)}</Column>
                <Column>{intl.formatMessage(messages.field)}</Column>
                <Column>{intl.formatMessage(messages.answer)}</Column>
                <Column>{intl.formatMessage(messages.archived)}</Column>
              </TableHeader>
              <TableBody
                items={answers}
                renderEmptyState={() => intl.formatMessage(messages.noAnswers)}
              >
                {({ id, patient, answer }) => {
                  const field = holderOf("field", answer.field);
                  return (
                    <Row id={id}>
                      <Cell>{patient.meta.pseudonym}</Cell>
                      <Cell>{field?.name === undefined ? answer.field : text(field.name)}</Cell>
                      <Cell>
                        {describe(
                          field?.type ? registry.annotationType(field.type) : undefined,
                          answer.value,
                          field?.config,
                          text,
                        )}
                      </Cell>
                      <Cell className="whitespace-nowrap">
                        {intl.formatMessage(versionMessage, { version: answer.manifestVersion })}
                      </Cell>
                    </Row>
                  );
                }}
              </TableBody>
            </Table>
          </section>
        </>
      )}
    </>
  );
}

export function ArchivePage() {
  usePageGuide(TOURS.archive);
  const { projectId } = route.useParams();
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <Link
        to="/projects/$projectId"
        params={{ projectId }}
        className="inline-flex items-center gap-1 self-start rounded-control text-sm text-fg-muted outline-none hover:text-fg focus-visible:focus-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        <FormattedMessage {...messages.back} />
      </Link>
      <Page projectId={projectId} />
    </div>
  );
}
