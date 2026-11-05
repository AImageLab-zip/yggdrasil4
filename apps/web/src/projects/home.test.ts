import { describe, expect, test } from "vitest";
import type { Schemas } from "../api/client.ts";
import type { PatientEntry } from "../data/projectIndex.ts";
import type { Project } from "./data.ts";
import { filterProjects, patientCounts, primaryAction, projectPages } from "./home.ts";

type Permission = Schemas["Permission"];

function project(overrides: Partial<Project>, permissions: Permission[] = []): Project {
  return {
    bannerAssetId: null,
    createdAt: "2026-01-01T00:00:00Z",
    demo: false,
    epoch: 1,
    id: "p",
    manifestVersion: 1,
    membership: {
      role: "annotator",
      permissions,
      siteId: null,
    } as unknown as Project["membership"],
    notes: null,
    open: false,
    protocol: null,
    publicTasks: [],
    quotas: {} as Project["quotas"],
    slug: "liver-ct",
    status: "active",
    summary: "",
    title: "Liver CT",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const ADMIN: Permission[] = [
  "data.read",
  "data.upload",
  "data.export",
  "members.manage",
  "manifest.edit",
  "usage.read",
];

describe("the project's home", () => {
  test("an admin of an active project sees every page but key changes", () => {
    expect(projectPages(project({ manifestVersion: 2 }, ADMIN))).toEqual([
      "upload",
      "statistics",
      "members",
      "processors",
      "export",
      "snapshots",
      "manifest",
      "archive",
    ]);
    expect(primaryAction(project({}, ADMIN))).toBe("workspace");
  });

  test("an annotator sees statistics, key changes and processors; no admin pages", () => {
    expect(projectPages(project({}, ["data.read", "annotations.write"]))).toEqual([
      "statistics",
      "keyChanges",
      "processors",
    ]);
  });

  test("a read-only project offers no upload and no manifest edit", () => {
    const pages = projectPages(project({ status: "read-only" }, ADMIN));
    expect(pages).not.toContain("upload");
    expect(pages).not.toContain("manifest");
    expect(pages).toContain("export");
  });

  test("before setup, admins set the project up and others have nothing to open", () => {
    expect(primaryAction(project({ status: "shell", manifestVersion: null }, ADMIN))).toBe("setup");
    expect(primaryAction(project({ status: "keyed", manifestVersion: null }, []))).toBeNull();
    expect(projectPages(project({ status: "shell", manifestVersion: null, epoch: 0 }, []))).toEqual(
      [],
    );
  });

  test("patients count as complete, started or not started from their flags", () => {
    const entry = (completion: Record<string, boolean>) => ({ completion }) as PatientEntry;
    const patients = new Map([
      ["a", entry({ t1: true, t2: true })],
      ["b", entry({ t1: true, t2: false })],
      ["c", entry({ t1: false })],
      ["d", entry({})],
    ]);
    expect(patientCounts({ patients })).toEqual({ done: 1, started: 1, todo: 2, total: 4 });
  });
});

describe("the projects list's search", () => {
  const list = [
    { title: "Liver CT", slug: "liver-ct", summary: "Segmentation of hepatic lesions" },
    { title: "Polmone", slug: "lung-xr", summary: "Radiografie del torace" },
    { title: "Città dermatology", slug: "derm", summary: "" },
  ];

  test("an empty query keeps every project", () => {
    expect(filterProjects(list, "  ")).toHaveLength(3);
  });

  test("matches title, slug and summary, every word, ignoring case and accents", () => {
    expect(filterProjects(list, "LIVER").map((p) => p.slug)).toEqual(["liver-ct"]);
    expect(filterProjects(list, "lung").map((p) => p.slug)).toEqual(["lung-xr"]);
    expect(filterProjects(list, "torace radiografie").map((p) => p.slug)).toEqual(["lung-xr"]);
    expect(filterProjects(list, "citta").map((p) => p.slug)).toEqual(["derm"]);
    expect(filterProjects(list, "liver torace")).toEqual([]);
  });
});
