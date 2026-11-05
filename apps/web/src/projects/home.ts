/**
 * The project page's landing and the projects list: which pages a member may open from a
 * project's home, where its patients stand, and the list's search. Pure, so tests read them
 * without rendering.
 */
import type { Schemas } from "../api/client.ts";
import type { ProjectIndex } from "../data/projectIndex.ts";
import { patientStatus } from "../workspace/worklist.ts";
import type { Project } from "./data.ts";

/** The pages a project's home links to, in the order their tiles show. */
export type ProjectPageKey =
  | "upload"
  | "statistics"
  | "members"
  | "keyChanges"
  | "processors"
  | "export"
  | "snapshots"
  | "manifest"
  | "archive";

/** The project's main action: annotating once it has data, setting it up before. */
export type ProjectAction = "workspace" | "setup";

/** Whether the project holds data the workspace opens. */
export function hasData(project: Project): boolean {
  return (
    project.status === "active" || project.status === "read-only" || project.status === "archived"
  );
}

const can = (project: Project, permission: Schemas["Permission"]) =>
  !!project.membership?.permissions.includes(permission);

/** The main action the member may take, if any. */
export function primaryAction(project: Project): ProjectAction | null {
  if (hasData(project)) return "workspace";
  if ((project.status === "shell" || project.status === "keyed") && can(project, "manifest.edit"))
    return "setup";
  return null;
}

/** The pages the member's role may open from the project's home. */
export function projectPages(project: Project): ProjectPageKey[] {
  const data = hasData(project);
  const manifest = project.manifestVersion ?? 0;
  const shown: Record<ProjectPageKey, boolean> = {
    upload:
      project.status === "active" &&
      project.manifestVersion !== null &&
      can(project, "data.upload"),
    statistics: data && manifest > 0,
    members: can(project, "members.manage"),
    keyChanges: !can(project, "members.manage") && project.epoch > 0,
    processors: data && manifest > 0,
    export: data && can(project, "data.export"),
    snapshots: data && can(project, "data.export") && manifest > 0,
    // Edits after publishing go through the setup wizard too.
    manifest: project.status === "active" && manifest > 0 && can(project, "manifest.edit"),
    archive: data && manifest > 1,
  };
  return (Object.keys(shown) as ProjectPageKey[]).filter((key) => shown[key]);
}

/** Where the index's patients stand, from their plaintext completion flags. */
export interface PatientCounts {
  readonly done: number;
  readonly started: number;
  readonly todo: number;
  readonly total: number;
}

export function patientCounts(index: Pick<ProjectIndex, "patients">): PatientCounts {
  let done = 0;
  let started = 0;
  for (const patient of index.patients.values()) {
    const status = patientStatus(patient.completion);
    if (status === "done") done += 1;
    else if (status === "started") started += 1;
  }
  const total = index.patients.size;
  return { done, started, todo: total - done - started, total };
}

/** From this many projects on, the list offers a search box. */
export const SEARCH_FROM = 6;

/** How many projects the list shows at first, and how many more each "Show more" adds. */
export const LIST_PAGE = 20;

/** The projects whose title, slug or summary hold every word of `query`, ignoring case and accents. */
export function filterProjects<T extends Pick<Project, "title" | "slug" | "summary">>(
  projects: readonly T[],
  query: string,
): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...projects];
  return projects.filter((project) => {
    const text = fold(`${project.title} ${project.slug} ${project.summary}`);
    return words.every((word) => text.includes(word));
  });
}

function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
}
