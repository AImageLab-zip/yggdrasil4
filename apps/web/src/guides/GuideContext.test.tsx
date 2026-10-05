import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Tour } from "@yggdrasil/specs";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { meQuery } from "../auth/session.ts";
import { GuideButton, GuideOffer, GuideProvider, usePageGuide } from "./GuideContext.tsx";
import { readGuideState, unseenNews, withNewsSeen, withSeen, writeGuideState } from "./store.ts";
import type { WhatsNew } from "./whatsNew.ts";

const page: Tour = { id: "test", steps: [{ anchor: "thing", body: [{ text: "The thing." }] }] };
const news: WhatsNew[] = [
  { id: "one", tour: { id: "n1", steps: [{ anchor: "thing", body: [{ text: "First news." }] }] } },
  { id: "two", tour: { id: "n2", steps: [{ anchor: "thing", body: [{ text: "Second news." }] }] } },
];

beforeEach(() => {
  localStorage.clear();
  // jsdom has no layout: give every element a box so the walkthrough finds it.
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(() => {
    const list = [new DOMRect(0, 0, 10, 10)];
    return Object.assign(list, { item: (i: number) => list[i] ?? null }) as unknown as DOMRectList;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const node of document.querySelectorAll(".driver-popover, .driver-overlay")) node.remove();
});

describe("guide state", () => {
  it("records offers and starts a new account at the latest news", () => {
    expect(readGuideState("u1")).toEqual({ seen: [] });
    const first = unseenNews(readGuideState("u1"), news);
    expect(first).toEqual({ unseen: [], start: { seen: [], whatsNew: "two" } });
    expect(unseenNews({ seen: [], whatsNew: "one" }, news).unseen.map((e) => e.id)).toEqual([
      "two",
    ]);
    expect(unseenNews({ seen: [], whatsNew: "unknown" }, news).unseen).toEqual([]);
    writeGuideState("u1", withNewsSeen(withSeen({ seen: [] }, "projects"), news));
    expect(readGuideState("u1")).toEqual({ seen: ["projects"], whatsNew: "two" });
    expect(readGuideState("u2")).toEqual({ seen: [] });
    localStorage.setItem("ygg-guides:u3", "{not json");
    expect(readGuideState("u3")).toEqual({ seen: [] });
  });
});

function Page({ firstRun }: { firstRun?: string }) {
  usePageGuide(page, firstRun);
  return (
    <div>
      <GuideOffer />
      <GuideButton />
      <p data-guide="thing">Thing</p>
    </div>
  );
}

function renderPage(firstRun?: string, entries: readonly WhatsNew[] = news) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(meQuery.queryKey, { id: "u1" } as never);
  const rootRoute = createRootRoute({
    component: () => (
      <GuideProvider news={entries}>
        <Page firstRun={firstRun} />
      </GuideProvider>
    ),
  });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory() });
  return render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en">
        <RouterProvider router={router} />
      </IntlProvider>
    </QueryClientProvider>,
  );
}

describe("GuideProvider", () => {
  it("starts the page's tour from the Guide button", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Guide" }));
    expect((await screen.findByRole("dialog")).textContent).toContain("The thing.");
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers a page's first-run tour once, then remembers it", async () => {
    const user = userEvent.setup();
    const { unmount } = renderPage("test.admin");
    await user.click(await screen.findByRole("button", { name: "Take the tour" }));
    expect((await screen.findByRole("dialog")).textContent).toContain("The thing.");
    expect(screen.queryByRole("button", { name: "Take the tour" })).toBeNull();
    expect(readGuideState("u1").seen).toEqual(["test.admin"]);
    unmount();
    renderPage("test.admin");
    await screen.findByRole("button", { name: "Guide" });
    expect(screen.queryByRole("button", { name: "Take the tour" })).toBeNull();
  });

  it("declines a first-run offer for good", async () => {
    const user = userEvent.setup();
    renderPage("test.viewer");
    await user.click(await screen.findByRole("button", { name: "No thanks" }));
    expect(screen.queryByRole("button", { name: "Take the tour" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(readGuideState("u1").seen).toEqual(["test.viewer"]);
  });

  it("shows what is new since the last visit, before any first-run offer", async () => {
    const user = userEvent.setup();
    writeGuideState("u1", { seen: [], whatsNew: "one" });
    renderPage("test.admin");
    await user.click(await screen.findByRole("button", { name: "Show me" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Second news.");
    expect(dialog.textContent).not.toContain("First news.");
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(readGuideState("u1").whatsNew).toBe("two");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Take the tour" })).toBeDefined(),
    );
  });

  it("shows no news to a new account", async () => {
    renderPage();
    await screen.findByRole("button", { name: "Guide" });
    await waitFor(() => expect(readGuideState("u1").whatsNew).toBe("two"));
    expect(screen.queryByRole("button", { name: "Show me" })).toBeNull();
  });
});
