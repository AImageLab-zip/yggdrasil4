/**
 * The project page's landing and the projects list: which pages a member may open from a
 * project's home, and the list's search. Pure, so tests read them without rendering.
 */
import type { Schemas } from "../api/client.ts";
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
  if (needsSetup(project)) return false;
  return (
    project.status === "active" || project.status === "read-only" || project.status === "archived"
  );
}

const can = (project: Project, permission: Schemas["Permission"]) =>
  !!project.membership?.permissions.includes(permission);

/**
 * Whether the project still needs its setup: before activation, or active with no published
 * manifest (the key activates a project, architecture §4, before the wizard's last step).
 */
export function needsSetup(project: Pick<Project, "status" | "manifestVersion">): boolean {
  if (project.status === "shell" || project.status === "keyed") return true;
  return project.status === "active" && !project.manifestVersion;
}

/** The main action the member may take, if any. */
export function primaryAction(project: Project): ProjectAction | null {
  if (needsSetup(project) && can(project, "manifest.edit")) return "setup";
  if (hasData(project)) return "workspace";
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
    // The signed key history and the audit log, for every member, once the key exists.
    keyChanges: !!project.membership && project.status !== "shell",
    processors: data && manifest > 0,
    export: data && can(project, "data.export"),
    snapshots: data && can(project, "data.export") && manifest > 0,
    // Edits after publishing go through the setup wizard too; a read-only project keeps admin
    // writes, an archived one shows its settings read-only (architecture §7).
    manifest: data && manifest > 0 && can(project, "manifest.edit"),
    archive: data && manifest > 1,
  };
  return (Object.keys(shown) as ProjectPageKey[]).filter((key) => shown[key]);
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

/** A column the projects table sorts by, and the direction. */
export interface ProjectSort {
  readonly column: "title" | "status" | "role";
  readonly direction: "ascending" | "descending";
}

const SORT_COLUMNS: readonly ProjectSort["column"][] = ["title", "status", "role"];

/** Home's table state in the URL: the search text (`q`) and the sort (`sort`: `title`, `-title`, …). */
export interface ProjectsSearch {
  readonly q?: string;
  readonly sort?: string;
}

export function parseProjectsSearch(search: Record<string, unknown>): ProjectsSearch {
  const q = typeof search.q === "string" && search.q.trim() ? search.q.slice(0, 200) : undefined;
  const sort = typeof search.sort === "string" && sortOf(search.sort) ? search.sort : undefined;
  return { ...(q !== undefined && { q }), ...(sort && { sort }) };
}

/** The sort a `sort` parameter names, or null. */
export function sortOf(value: string | undefined): ProjectSort | null {
  if (!value) return null;
  const descending = value.startsWith("-");
  const column = SORT_COLUMNS.find((c) => c === (descending ? value.slice(1) : value));
  return column ? { column, direction: descending ? "descending" : "ascending" } : null;
}

/** A sort as its `sort` parameter. */
export function sortParam(sort: ProjectSort): string {
  return sort.direction === "descending" ? `-${sort.column}` : sort.column;
}

/** A header's click: ascending, then descending, then the server's order again. */
export function nextSort(
  current: ProjectSort | null,
  column: ProjectSort["column"],
): ProjectSort | null {
  if (current?.column !== column) return { column, direction: "ascending" };
  return current.direction === "ascending" ? { column, direction: "descending" } : null;
}

/** Statuses in the order of a project's life. */
const STATUS_ORDER: readonly Project["status"][] = [
  "shell",
  "keyed",
  "active",
  "read-only",
  "archived",
  "suspended",
];

/** The projects sorted by `sort`, ties by title; a new array. */
export function sortProjects<T extends Pick<Project, "title" | "status" | "membership">>(
  projects: readonly T[],
  sort: ProjectSort,
  locale: string,
): T[] {
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  const key = (project: T): string | number => {
    if (sort.column === "status") return STATUS_ORDER.indexOf(project.status);
    if (sort.column === "role") return project.membership?.role ?? "";
    return project.title;
  };
  const sign = sort.direction === "ascending" ? 1 : -1;
  return [...projects].sort((a, b) => {
    const left = key(a);
    const right = key(b);
    const order =
      typeof left === "number" && typeof right === "number"
        ? left - right
        : collator.compare(String(left), String(right));
    return sign * order || collator.compare(a.title, b.title);
  });
}
