import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Manifest, Task } from "@yggdrasil/specs";
import { expectNoAxeViolations } from "@yggdrasil/ui/testing";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it } from "vitest";
import { messages } from "../i18n/index.ts";
import { TaskGuidelines } from "./TaskGuidelines.tsx";

afterEach(cleanup);

const task = (id: string, name: string): Task =>
  ({ id, name, type: "ygg.value.text@1", level: "series", config: {} }) as never;
const tasks = [task("finding", "Finding"), task("organ", "Organ"), task("note", "Note")];
const manifest = {
  manifestVersion: 1,
  modalities: [],
  tasks,
  guides: { tasks: { finding: "Look at every slice.", organ: "Outline the whole organ." } },
} as unknown as Manifest;

function show(current: string | undefined) {
  return (
    <IntlProvider locale="en" messages={messages}>
      <TaskGuidelines
        manifest={manifest}
        tasks={tasks}
        current={current}
        registry={new PluginRegistry()}
        projectId="p"
        taskName={(item) => String(item.name)}
      />
    </IntlProvider>
  );
}

describe("the Guidelines panel", () => {
  it("folds a section per task, the current one unfolded, and again on another task", async () => {
    const view = render(show("organ"));
    const user = userEvent.setup();
    // Tasks without guidance have no section.
    expect(screen.queryByRole("button", { name: "Note" })).toBeNull();
    const finding = screen.getByRole("button", { name: "Finding" });
    const organ = screen.getByRole("button", { name: "Organ" });
    expect(finding.getAttribute("aria-expanded")).toBe("false");
    expect(organ.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Outline the whole organ.")).toBeTruthy();
    expect(screen.queryByText("Look at every slice.")).toBeNull();
    await user.click(finding);
    expect(screen.getByText("Look at every slice.")).toBeTruthy();
    await expectNoAxeViolations();
    // Another task opened in the task panel: its section alone.
    view.rerender(show("finding"));
    expect(screen.getByRole("button", { name: "Finding" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(screen.getByRole("button", { name: "Organ" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    // View mode: the first task.
    view.rerender(show(undefined));
    expect(screen.getByRole("button", { name: "Finding" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
  });
});
