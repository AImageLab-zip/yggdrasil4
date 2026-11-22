import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, test } from "vitest";
import { messages } from "../i18n/index.ts";
import { NeedItem } from "./NeedItem.tsx";
import type { Need } from "./needs.ts";

afterEach(() => {
  cleanup();
});

const project = { id: "00000000-0000-4000-8000-000000000001", title: "Chest CT" };

async function renderNeed(need: Need, inProject = false) {
  const rootRoute = createRootRoute({
    component: () => (
      <ul>
        <NeedItem need={need} inProject={inProject} />
      </ul>
    ),
  });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory() });
  render(
    <IntlProvider locale="en" messages={messages}>
      <RouterProvider router={router} />
    </IntlProvider>,
  );
  return screen.findByRole("listitem");
}

describe("NeedItem", () => {
  test("the items left in the reader's queue open the workspace", async () => {
    const need: Need = { kind: "queue", project, count: 12 };
    const item = await renderNeed(need, true);
    expect(item.textContent).toContain("12 items left in your queue");
    expect(item.querySelector("a")?.getAttribute("href")).toContain("mode=annotate");
  });

  test("names the project on Home, not on the project's own page", async () => {
    const need: Need = { kind: "consensus", project, count: 2, item: "item-1" };
    expect((await renderNeed(need)).textContent).toContain("Chest CT");
    cleanup();
    const item = await renderNeed(need, true);
    expect(item.textContent).not.toContain("Chest CT");
    expect(item.textContent).toContain("2 items ready for consensus");
  });

  test("opens the waiting item and the first draft in annotation mode", async () => {
    await renderNeed({ kind: "consensus", project, count: 1, item: "item-1" });
    const open = screen.getByRole("link", { name: "Open" }).getAttribute("href");
    expect(open).toContain("item=item-1");
    expect(open).toContain("mode=annotate");
    cleanup();
    await renderNeed({ kind: "drafts", project, count: 3, item: "item-2" });
    const next = screen.getByRole("link", { name: "Continue" }).getAttribute("href");
    expect(next).toContain("item=item-2");
    expect(next).toContain("mode=annotate");
  });
});
