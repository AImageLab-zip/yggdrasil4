import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { createIntl, IntlProvider } from "react-intl";
import { afterEach, describe, expect, it } from "vitest";
import { messages } from "../i18n/index.ts";
import { requestedModalities } from "../pages/RequestProject.tsx";
import { DailyColumns, fillDays, lastDays, niceMax } from "./charts.tsx";
import {
  type AdminProject,
  filterRequests,
  isOpen,
  type ProjectRequest,
  SLUG_PATTERN,
  slugify,
  statusActions,
} from "./data.ts";
import { formatBytes } from "./format.ts";
import { filterProjects, sortProjects } from "./ProjectsPage.tsx";

afterEach(cleanup);

function project(
  slug: string,
  overrides: Partial<Omit<AdminProject, "usage">> & { usage?: Partial<AdminProject["usage"]> } = {},
): AdminProject {
  const { usage, ...rest } = overrides;
  return {
    id: `00000000-0000-7000-8000-${slug.padStart(12, "0").slice(-12)}`,
    slug,
    title: slug.toUpperCase(),
    summary: "",
    status: "active",
    epoch: 1,
    manifestVersion: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    creatorId: "00000000-0000-7000-8000-000000000001",
    resumeStatus: null,
    quotas: { storageBytes: 100, members: 10, processors: 2, exportBytes: 100 },
    recovery: { mode: "re-share", adminsWithKey: 2 },
    usage: {
      storageBytes: 0,
      patients: 0,
      studies: 0,
      series: 0,
      annotations: 0,
      members: 1,
      pendingMembers: 0,
      processors: 0,
      exportBytes: 0,
      jobsFailed7d: 0,
      lastActivityAt: null,
      ...usage,
    },
    ...rest,
  };
}

describe("projects table", () => {
  const rows = [
    project("beta", { usage: { storageBytes: 5, patients: 3 } }),
    project("alpha", { status: "read-only", usage: { storageBytes: 9, patients: 1 } }),
    project("gamma", { status: "archived", usage: { storageBytes: 1, patients: 3 } }),
  ];

  it("sorts by any column, ties by slug", () => {
    const slugs = (list: AdminProject[]) => list.map((p) => p.slug);
    expect(slugs(sortProjects(rows, { column: "title", direction: "ascending" }))).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
    expect(slugs(sortProjects(rows, { column: "storage", direction: "descending" }))).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
    expect(slugs(sortProjects(rows, { column: "patients", direction: "descending" }))).toEqual([
      "beta",
      "gamma",
      "alpha",
    ]);
  });

  it("filters by text and status", () => {
    expect(filterProjects(rows, "AL", "all").map((p) => p.slug)).toEqual(["alpha"]);
    expect(filterProjects(rows, "", "archived").map((p) => p.slug)).toEqual(["gamma"]);
    expect(filterProjects(rows, "beta", "read-only")).toEqual([]);
  });
});

describe("status actions", () => {
  it("offers what the server allows from each status", () => {
    expect(statusActions({ status: "active", resumeStatus: null })).toEqual([
      "read-only",
      "archived",
      "suspended",
    ]);
    expect(statusActions({ status: "read-only", resumeStatus: null })).toEqual([
      "active",
      "archived",
      "suspended",
    ]);
    expect(statusActions({ status: "archived", resumeStatus: null })).toEqual([
      "read-only",
      "suspended",
    ]);
    expect(statusActions({ status: "shell", resumeStatus: null })).toEqual([
      "archived",
      "suspended",
    ]);
    expect(statusActions({ status: "suspended", resumeStatus: "keyed" })).toEqual(["resume"]);
  });
});

describe("chart helpers", () => {
  it("fills sparse days and picks clean axis maxima", () => {
    const dates = lastDays(3, new Date("2026-10-05T23:30:00Z"));
    expect(dates).toEqual(["2026-10-03", "2026-10-04", "2026-10-05"]);
    expect(
      fillDays(dates, [{ date: "2026-10-04", uploads: 7 }], (row) => row.uploads).map(
        (d) => d.value,
      ),
    ).toEqual([0, 7, 0]);
    expect([0, 1, 3, 7, 12, 99, 101].map(niceMax)).toEqual([1, 1, 5, 10, 20, 100, 200]);
  });

  it("formats bytes in binary units", () => {
    const intl = createIntl({ locale: "en", messages });
    expect(formatBytes(intl, 512)).toBe("512 B");
    expect(formatBytes(intl, 1536 * 1024)).toBe("1.5 MiB");
    expect(formatBytes(intl, 100 * 2 ** 30)).toBe("100 GiB");
  });
});

describe("DailyColumns", () => {
  it("reads out the day picked with the keyboard and shows a table view", async () => {
    const series = fillDays(
      lastDays(5, new Date("2026-10-05T12:00:00Z")),
      [
        { date: "2026-10-02", n: 4 },
        { date: "2026-10-05", n: 1 },
      ],
      (row) => row.n,
    );
    render(
      <IntlProvider locale="en" messages={messages}>
        <main>
          <DailyColumns title="Uploads per day" series={series} guide="chart" />
        </main>
      </IntlProvider>,
    );
    const plot = screen.getByRole("slider", { name: "Uploads per day" });
    expect(screen.getByText("5 in total; at most 4 on Oct 2.")).toBeDefined();
    await userEvent.tab();
    expect(document.activeElement).toBe(plot);
    expect(plot.getAttribute("aria-valuetext")).toBe("Oct 5: 1");
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    expect(plot.getAttribute("aria-valuetext")).toBe("Oct 2: 4");
    await userEvent.keyboard("{Home}");
    expect(plot.getAttribute("aria-valuetext")).toBe("Oct 1: 0");
    await userEvent.click(screen.getByRole("button", { name: "Show as table" }));
    const table = screen.getByRole("grid", { name: "Uploads per day" });
    expect(table.querySelectorAll('[role="row"]')).toHaveLength(3);
    await expectNoAxeViolations();
  });
});

function request(id: string, overrides: Partial<ProjectRequest> = {}): ProjectRequest {
  return {
    id: `00000000-0000-7000-8000-${id.padStart(12, "0").slice(-12)}`,
    email: `${id}@example.org`,
    requesterName: `Requester ${id}`,
    institution: "UNIMORE",
    projectTitle: `Project ${id}`,
    summary: "",
    modalities: [],
    dataVolume: "10 GB",
    annotators: 2,
    ethics: "approved",
    duration: "1 year",
    support: "hosted",
    status: "pending",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    handledAt: null,
    handledBy: null,
    reply: null,
    projectId: null,
    ...overrides,
  };
}

describe("project requests", () => {
  const rows = [
    request("a"),
    request("b", { status: "details-requested", institution: "Policlinico" }),
    request("c", { status: "approved" }),
    request("d", { status: "declined", email: "someone@hospital.example" }),
  ];
  const ids = (list: ProjectRequest[]) => list.map((r) => r.requesterName.slice(-1));

  it("keeps open requests by default, any status on demand", () => {
    expect(rows.filter(isOpen).length).toBe(2);
    expect(ids(filterRequests(rows, "open", ""))).toEqual(["a", "b"]);
    expect(ids(filterRequests(rows, "approved", ""))).toEqual(["c"]);
    expect(ids(filterRequests(rows, "all", ""))).toEqual(["a", "b", "c", "d"]);
  });

  it("filters by title, name, institution or email", () => {
    expect(ids(filterRequests(rows, "all", "policlinico"))).toEqual(["b"]);
    expect(ids(filterRequests(rows, "all", "HOSPITAL"))).toEqual(["d"]);
    expect(ids(filterRequests(rows, "open", "hospital"))).toEqual([]);
  });

  it("suggests slugs that the server accepts", () => {
    expect(slugify("Brain MRI — Modena 2026")).toBe("brain-mri-modena-2026");
    expect(slugify("  Étude pulmonaire (COPD)!  ")).toBe("etude-pulmonaire-copd");
    expect(slugify("x".repeat(80))).toHaveLength(63);
    expect(slugify(`${"a".repeat(62)} b`)).toBe("a".repeat(62));
    for (const title of ["Brain MRI", "Ünïcödé", `${"a".repeat(62)} b`]) {
      expect(SLUG_PATTERN.test(slugify(title))).toBe(true);
    }
    expect(slugify("—")).toBe("");
  });

  it("sends checked and typed modalities once each", () => {
    expect(requestedModalities(["CT", "MR"], " MR, Ultrasound ,, OCT")).toEqual([
      "CT",
      "MR",
      "Ultrasound",
      "OCT",
    ]);
    expect(requestedModalities([], "")).toEqual([]);
    expect(requestedModalities([], "x".repeat(150))[0]).toHaveLength(100);
  });
});
