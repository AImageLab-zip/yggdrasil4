import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { WorkspaceShell } from "@yggdrasil/viewer-shell";
import { useState } from "react";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OpenedRow } from "../crypto/service.ts";
import { type ListedRow, ProjectIndex } from "../data/projectIndex.ts";
import { messages } from "../i18n/index.ts";
import { Worklist, type WorklistProps, type WorklistView } from "./Worklist.tsx";
import { ancestorKeys, locate, patientStatus, progress, worklistTree } from "./worklist.ts";

const MODENA = "01928c4e-0000-7000-8000-00000000000a";
const BOLOGNA = "01928c4e-0000-7000-8000-00000000000b";
const sites = [
  { id: MODENA, name: "Modena", createdAt: "", updatedAt: "" },
  { id: BOLOGNA, name: "Bologna", createdAt: "", updatedAt: "" },
];
const at = "2026-10-04T10:00:00Z";
const encMeta = { enc: "", epoch: 1, keyMode: "derived" as const, revision: 0 };
const row = { encMeta, createdAt: at, updatedAt: at, deletedAt: null };

/** Two patients at two sites: MO-001 (done, a CT study), BO-002 (started), and one unreadable. */
function seedIndex(): ProjectIndex {
  const index = new ProjectIndex();
  index.apply(
    "patient",
    [
      { ...row, id: "p1", siteId: MODENA, completion: { finding: true } },
      { ...row, id: "p2", siteId: BOLOGNA, completion: { finding: true, other: false } },
      { ...row, id: "p3", siteId: BOLOGNA, completion: {} },
    ] satisfies ListedRow[],
    [
      { id: "p1", meta: { kind: "patient", pseudonym: "MO-001" }, revision: 0 },
      { id: "p2", meta: { kind: "patient", pseudonym: "BO-002" }, revision: 0 },
      { id: "p3", error: "authentication-failed" },
    ] satisfies OpenedRow[],
  );
  index.apply(
    "study",
    [{ ...row, id: "st1", siteId: MODENA, patientId: "p1", ordinal: 0 }],
    [{ id: "st1", meta: { kind: "study", label: "Baseline", date: "2019-03-02" }, revision: 0 }],
  );
  const series = { ...row, siteId: MODENA, studyId: "st1", plugin: "ygg.volume@1" };
  index.apply(
    "series",
    [
      { ...series, id: "se1", modality: "ct", assetCount: 12, totalBytes: 1, deidReceipt: null },
      { ...series, id: "se2", modality: "mri", assetCount: 0, totalBytes: 0, deidReceipt: null },
    ] as ListedRow[],
    [
      { id: "se1", meta: { kind: "series", description: "CT chest" }, revision: 0 },
      { id: "se2", meta: { kind: "series", description: "MR T1" }, revision: 0 },
    ],
  );
  return index;
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Keeps the worklist's view as the workspace page does. */
function Host(props: Omit<WorklistProps, "view" | "onViewChange">) {
  const [view, setView] = useState<WorklistView | null>(null);
  return <Worklist {...props} view={view} onViewChange={setView} />;
}

function renderWorklist(props: Partial<WorklistProps> = {}) {
  const onSelect = vi.fn();
  const onRefresh = vi.fn();
  const index = props.index ?? seedIndex();
  render(
    <IntlProvider locale="en" messages={messages}>
      <WorkspaceShell
        header={null}
        worklist={
          <Host
            index={index}
            sites={sites}
            scopedSiteId={null}
            selected={undefined}
            onSelect={onSelect}
            syncing={false}
            onRefresh={onRefresh}
            {...props}
          />
        }
        taskPanel={null}
      >
        {null}
      </WorkspaceShell>
    </IntlProvider>,
  );
  return { onSelect, onRefresh, tree: screen.getByRole("treegrid") };
}

describe("worklist model", () => {
  test("patient status follows the completion flags", () => {
    expect(patientStatus({})).toBe("todo");
    expect(patientStatus({ a: false })).toBe("todo");
    expect(patientStatus({ a: true, b: false })).toBe("started");
    expect(patientStatus({ a: true, b: true })).toBe("done");
    expect(progress(seedIndex())).toEqual({ done: 1, total: 2 });
  });

  test("locates items with their ancestors", () => {
    const index = seedIndex();
    const series = locate(index, "se1");
    expect([series.patient?.id, series.study?.id, series.series?.id]).toEqual(["p1", "st1", "se1"]);
    expect(ancestorKeys(series)).toEqual(["p1", "st1"]);
    expect(ancestorKeys(locate(index, "st1"))).toEqual(["p1"]);
    expect(ancestorKeys(locate(index, "p1"))).toEqual([]);
    expect(locate(index, "missing")).toEqual({});
    expect(locate(index, undefined)).toEqual({});
    const tree = worklistTree(index, { siteId: MODENA });
    expect(tree.map((n) => n.id)).toEqual(["p1"]);
  });
});

describe("Worklist", () => {
  test("lists patients → studies → series with status, and selects", async () => {
    const { onSelect, tree } = renderWorklist();
    const patients = within(tree).getAllByRole("row");
    expect(patients.map((r) => r.textContent)).toEqual([
      "BO-002In progressBologna",
      "MO-001CompleteModena",
    ]);
    expect(screen.getByText("2 patients")).toBeDefined();
    expect(
      screen.getByText("1 record could not be decrypted or verified and is not listed."),
    ).toBeDefined();

    await userEvent.click(within(patients[1] as HTMLElement).getByRole("button"));
    const study = within(tree).getByRole("row", { name: /Baseline/ });
    expect(study.textContent).toBe("Baseline2019-03-02");
    await userEvent.click(within(study).getByRole("button"));
    expect(within(tree).getByRole("row", { name: /CT chest/ }).textContent).toBe(
      "CT chestct12 images",
    );
    const empty = within(tree).getByRole("row", { name: /MR T1/ });
    expect(empty.textContent).toBe("MR T1mriNo images");
    await userEvent.click(empty);
    expect(onSelect).toHaveBeenCalledWith("se2");
    await expectNoAxeViolations();
  });

  test("searches pseudonyms and filters by site", async () => {
    const { tree } = renderWorklist();
    await userEvent.type(screen.getByRole("searchbox", { name: "Search pseudonyms" }), "mo");
    expect(
      within(tree)
        .getAllByRole("row")
        .map((r) => r.textContent),
    ).toEqual(["MO-001CompleteModena"]);
    expect(screen.getByText("1 of 2 patients")).toBeDefined();
    await userEvent.type(screen.getByRole("searchbox"), "x");
    expect(within(tree).getByText("No patient matches.")).toBeDefined();
    await userEvent.clear(screen.getByRole("searchbox"));

    await userEvent.click(screen.getByRole("button", { name: /Site/ }));
    await userEvent.click(screen.getByRole("option", { name: "Bologna" }));
    expect(
      within(tree)
        .getAllByRole("row")
        .map((r) => r.textContent),
    ).toEqual(["BO-002In progressBologna"]);
  });

  test("a site-scoped member sees the scope and no site filter", () => {
    const index = new ProjectIndex();
    renderWorklist({ index, scopedSiteId: BOLOGNA });
    expect(screen.getByText("Site: Bologna")).toBeDefined();
    expect(screen.queryByRole("button", { name: /Site/ })).toBeNull();
    expect(screen.getByText("No patients yet.")).toBeDefined();
  });

  test("opens with the selected item's ancestors expanded; refreshes on request", async () => {
    const { tree, onRefresh } = renderWorklist({ selected: "se1" });
    const selected = within(tree).getByRole("row", { name: /CT chest/ });
    expect(selected.getAttribute("aria-selected")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Refresh the worklist" }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });
});
