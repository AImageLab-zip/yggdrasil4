import { describe, expect, it } from "vitest";
import { parseJobsSearch } from "./search.ts";

describe("the jobs list's URL filters", () => {
  it("keeps the filters and drops what is malformed", () => {
    expect(
      parseJobsSearch({ status: "failed", processor: "p1", from: "2026-10-01", to: "2026-10-14" }),
    ).toEqual({ status: "failed", processor: "p1", from: "2026-10-01", to: "2026-10-14" });
    expect(parseJobsSearch({ view: "jobs", job: "01a1f398-1047-7000-8000-000000000000" })).toEqual({
      view: "jobs",
      job: "01a1f398-1047-7000-8000-000000000000",
    });
    expect(
      parseJobsSearch({
        status: "",
        processor: 3,
        from: "yesterday",
        to: "x".repeat(10),
        extra: "y",
      }),
    ).toEqual({});
  });

  it("keeps the view and the pipeline's node", () => {
    expect(parseJobsSearch({ view: "jobs", node: "processor:seg" })).toEqual({
      view: "jobs",
      node: "processor:seg",
    });
    expect(parseJobsSearch({ view: "graph", node: "" })).toEqual({});
  });
});
