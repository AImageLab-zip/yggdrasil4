/**
 * What "Suggest a change" attaches to feedback (`POST /v1/feedback`), and the prefilled GitHub
 * issue the console opens from it. Pure functions: the dialog gathers the facts, the tests check
 * what is kept. Never a query string (it can carry search text) and never page content: only
 * where the user was, the app's version, and their browser.
 */
import type { Schemas } from "../api/client.ts";

export type FeedbackContext = Schemas["FeedbackContext"];
export type FeedbackKind = Schemas["FeedbackKind"];
export type FeedbackItem = Schemas["FeedbackOut"];

/** What the dialog reads from the page, the build and the browser. */
export interface PageFacts {
  /** The route pattern (`/projects/$projectId/workspace`). */
  route: string;
  /** The page's path; anything from `?` or `#` on is dropped. */
  path: string;
  title: string;
  version: string;
  commit: string;
  locale: string;
  userAgent: string;
  viewport: { width: number; height: number };
  /** The project on screen, on a project's pages. */
  project?: { slug: string; title: string } | undefined;
}

/** `path` without its query string or fragment. */
export function withoutQuery(path: string): string {
  return path.split(/[?#]/, 1)[0] ?? "";
}

const clip = (text: string, length = 200) => text.slice(0, length);

/** The context sent with feedback, within the server's limits. */
export function feedbackContext(facts: PageFacts): FeedbackContext {
  return {
    route: clip(withoutQuery(facts.route)),
    path: clip(withoutQuery(facts.path), 500),
    title: clip(facts.title),
    version: clip(facts.version),
    commit: clip(facts.commit),
    locale: clip(facts.locale),
    browser: clip(facts.userAgent),
    viewport: {
      width: Math.max(0, Math.round(facts.viewport.width)),
      height: Math.max(0, Math.round(facts.viewport.height)),
    },
    ...(facts.project && {
      project: { slug: clip(facts.project.slug), title: clip(facts.project.title) },
    }),
  };
}

/** The labels of the issue's context table, in the console's language. */
export interface IssueLabels {
  kind: string;
  heading: string;
  page: string;
  route: string;
  title: string;
  project: string;
  version: string;
  locale: string;
  browser: string;
  viewport: string;
  sentBy: string;
  sentAt: string;
}

/** A table cell: no pipe or line break may end it early. */
function cell(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim() || "–";
}

/** The longest text an issue body carries (GitHub refuses very long URLs). */
const ISSUE_TEXT = 3000;

/**
 * GitHub's "new issue" page in `sourceUrl`, prefilled with the feedback: its kind and text, and
 * its context as a table. Issues are public, so the sender's email is left out (their name
 * stays) unless `withEmail`.
 */
export function issueUrl(
  sourceUrl: string,
  item: Pick<FeedbackItem, "kind" | "text" | "context" | "createdAt">,
  labels: IssueLabels,
  options: { withEmail?: boolean } = {},
): string {
  const { context } = item;
  const firstLine = item.text.trim().split("\n", 1)[0] ?? "";
  const title = `${labels.kind}: ${firstLine.length > 80 ? `${firstLine.slice(0, 79)}…` : firstLine}`;
  const text =
    item.text.length > ISSUE_TEXT ? `${item.text.slice(0, ISSUE_TEXT)}\n\n[…]` : item.text;
  const sender = context.user
    ? options.withEmail
      ? `${context.user.name} <${context.user.email}>`
      : context.user.name
    : "";
  const rows: [string, string][] = [
    [labels.page, context.path ? `\`${context.path}\`` : ""],
    [labels.route, context.route ? `\`${context.route}\`` : ""],
    [labels.title, context.title ?? ""],
    [labels.project, context.project ? `${context.project.title} (${context.project.slug})` : ""],
    [
      labels.version,
      [context.version, context.commit && context.commit !== "unknown" ? context.commit : ""]
        .filter(Boolean)
        .join(" "),
    ],
    [labels.locale, context.locale ?? ""],
    [labels.browser, context.browser ?? ""],
    [
      labels.viewport,
      context.viewport ? `${context.viewport.width}×${context.viewport.height}` : "",
    ],
    [labels.sentBy, sender],
    [labels.sentAt, item.createdAt],
  ];
  const table = [
    `| | |`,
    `| --- | --- |`,
    ...rows
      .filter(([, value]) => value)
      .map(([name, value]) => `| ${cell(name)} | ${cell(value)} |`),
  ].join("\n");
  const body = `${text}\n\n### ${labels.heading}\n\n${table}\n`;
  const query = new URLSearchParams({ title, body, labels: "feedback" });
  return `${sourceUrl.replace(/\/+$/, "")}/issues/new?${query.toString()}`;
}
