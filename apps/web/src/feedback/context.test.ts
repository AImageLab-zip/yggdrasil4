import { describe, expect, it } from "vitest";
import {
  feedbackContext,
  type IssueLabels,
  issueUrl,
  type PageFacts,
  withoutQuery,
} from "./context.ts";

const facts: PageFacts = {
  route: "/projects/$projectId/workspace",
  path: "/projects/0190f0f0-0000-7000-8000-000000000000/workspace?item=abc&q=Rossi#frame-3",
  title: "Workspace · Glioma",
  version: "0.4.0",
  commit: "unknown",
  locale: "it",
  userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
  viewport: { width: 1440.4, height: 900 },
};

const labels: IssueLabels = {
  kind: "Idea",
  heading: "Context",
  page: "Page",
  route: "Route",
  title: "Title",
  project: "Project",
  version: "Version",
  locale: "Language",
  browser: "Browser",
  viewport: "Window",
  sentBy: "Sent by",
  sentAt: "Sent at",
};

describe("feedback context", () => {
  it("drops query strings and fragments", () => {
    expect(withoutQuery("/a/b?x=1#y")).toBe("/a/b");
    expect(withoutQuery("/a/b#y?x")).toBe("/a/b");
    expect(withoutQuery("/a")).toBe("/a");
    const context = feedbackContext(facts);
    expect(context.path).toBe("/projects/0190f0f0-0000-7000-8000-000000000000/workspace");
    expect(JSON.stringify(context)).not.toContain("Rossi");
    expect(JSON.stringify(context)).not.toContain("item=");
  });

  it("includes the project only on a project's pages", () => {
    expect(feedbackContext(facts).project).toBeUndefined();
    const context = feedbackContext({
      ...facts,
      project: { slug: "glioma", title: "Glioma follow-up" },
    });
    expect(context.project).toEqual({ slug: "glioma", title: "Glioma follow-up" });
  });

  it("keeps within the server's limits", () => {
    const context = feedbackContext({
      ...facts,
      path: `/${"a".repeat(900)}`,
      userAgent: "u".repeat(900),
    });
    expect(context.path).toHaveLength(500);
    expect(context.browser).toHaveLength(200);
    expect(context.viewport).toEqual({ width: 1440, height: 900 });
    expect(context.route).toBe("/projects/$projectId/workspace");
    expect(context.locale).toBe("it");
  });
});

describe("GitHub issue", () => {
  const item = {
    kind: "idea" as const,
    text: "Wider table | please\nSecond line",
    createdAt: "2026-11-19T10:00:00Z",
    context: {
      ...feedbackContext({ ...facts, project: { slug: "glioma", title: "Glioma" } }),
      user: { name: "Ada Rossi", email: "ada@example.org" },
    },
  };

  it("prefills title, body and label, without the sender's email", () => {
    const url = new URL(issueUrl("https://github.com/AImageLab-zip/yggdrasil4/", item, labels));
    expect(url.origin + url.pathname).toBe(
      "https://github.com/AImageLab-zip/yggdrasil4/issues/new",
    );
    expect(url.searchParams.get("labels")).toBe("feedback");
    expect(url.searchParams.get("title")).toBe("Idea: Wider table | please");
    const body = url.searchParams.get("body") ?? "";
    expect(body).toContain("Wider table | please\nSecond line");
    expect(body).toContain("| Sent by | Ada Rossi |");
    expect(body).toContain("| Project | Glioma (glioma) |");
    expect(body).toContain("| Window | 1440×900 |");
    expect(body).not.toContain("ada@example.org");
    // An unknown commit is not shown.
    expect(body).toContain("| Version | 0.4.0 |");
  });

  it("adds the email only when asked", () => {
    const url = new URL(issueUrl("https://github.com/o/r", item, labels, { withEmail: true }));
    expect(url.searchParams.get("body")).toContain("Ada Rossi <ada@example.org>");
  });

  it("escapes table cells and shortens long texts", () => {
    const url = new URL(
      issueUrl(
        "https://github.com/o/r",
        { ...item, text: "x".repeat(5000), context: { ...item.context, title: "a|b\nc" } },
        labels,
      ),
    );
    const body = url.searchParams.get("body") ?? "";
    expect(body).toContain("| Title | a\\|b c |");
    expect(body.indexOf("[…]")).toBeGreaterThan(2999);
    expect((url.searchParams.get("title") ?? "").length).toBeLessThanOrEqual(86);
  });
});
