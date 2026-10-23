import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { createIntl, IntlProvider } from "react-intl";
import { afterEach, describe, expect, it } from "vitest";
import { messages } from "../i18n/index.ts";
import { requestedModalities } from "../pages/RequestProject.tsx";
import { DailyColumns, fillDays, lastDays, niceMax } from "./charts.tsx";
import {
  adminProjectsQuery,
  filterRequests,
  isOpen,
  nextBefore,
  type ProjectRequest,
  projectSlugsQuery,
  SLUG_PATTERN,
  slugify,
  statusActions,
} from "./data.ts";
import { formatBytes } from "./format.ts";
import { DEFAULT_PAGE_SIZE, storedPageSize, usePageSize } from "./Pager.tsx";

afterEach(cleanup);

describe("projects table", () => {
  it("asks the server for one page, trimmed filters in the key", () => {
    const view = {
      text: "  glioma ",
      status: "all",
      sort: "storage",
      order: "desc",
      pageSize: 25,
    } as const;
    const first = adminProjectsQuery({ ...view, page: 0 });
    const third = adminProjectsQuery({ ...view, page: 2 });
    expect(first.queryKey).toEqual([
      "admin",
      "projects",
      "table",
      { ...view, text: "glioma", page: 0 },
    ]);
    expect(third.queryKey).not.toEqual(first.queryKey);
    expect(adminProjectsQuery({ ...view, page: 0, pageSize: 50 }).queryKey).not.toEqual(
      first.queryKey,
    );
  });

  it("looks project slugs up once per set of IDs", () => {
    const a = "00000000-0000-7000-8000-00000000000a";
    const b = "00000000-0000-7000-8000-00000000000b";
    expect(projectSlugsQuery([b, a, b]).queryKey).toEqual(projectSlugsQuery([a, b]).queryKey);
  });
});

describe("console paging", () => {
  afterEach(() => localStorage.clear());

  it("starts at 25 rows and remembers a chosen size per table", async () => {
    const { renderHook, act } = await import("@testing-library/react");
    expect(DEFAULT_PAGE_SIZE).toBe(25);
    expect(storedPageSize("projects")).toBe(25);
    const { result } = renderHook(() => usePageSize("projects"));
    act(() => result.current[1](100));
    expect(result.current[0]).toBe(100);
    expect(storedPageSize("projects")).toBe(100);
    expect(storedPageSize("audit")).toBe(25);
    localStorage.setItem("ygg-console-page-size-audit", "7");
    expect(storedPageSize("audit")).toBe(25);
  });

  it("pages a chain before the last event of a full page only", () => {
    const events = (seqs: number[]) => seqs.map((seq) => ({ seq }) as never);
    expect(nextBefore(events([10, 9]), 2)).toBe(9);
    expect(nextBefore(events([10]), 2)).toBeUndefined();
    expect(nextBefore(events([2, 1]), 2)).toBeUndefined();
    expect(nextBefore([], 2)).toBeUndefined();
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

describe("the instance audit table (WP-107)", () => {
  it("names an account that is an event's object by its email", async () => {
    const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
    const { AuditTable } = await import("./AuditTable.tsx");
    const user = "00000000-0000-7000-8000-0000000000aa";
    const client = new QueryClient();
    client.setQueryData(["admin", "actor", user], "reader@example.org");
    const event = {
      id: "e1",
      seq: 1,
      action: "user.identity-reset",
      actorId: null,
      objectId: user,
      occurredAt: "2026-10-14T10:00:00Z",
      hasReason: false,
    };
    render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en" messages={messages}>
          <AuditTable label="Audit" events={[event as never]} guide="audit" />
        </IntlProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("reader@example.org")).toBeTruthy();
  });
});
