import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it } from "vitest";
import { RouteTitle } from "./RouteTitle.tsx";

afterEach(cleanup);

function setup(path: string) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["projects", "p1"], { title: "Lung nodules" });
  const root = createRootRoute({
    component: () => (
      <>
        <RouteTitle />
        <nav>
          <Link to="/projects/$projectId/people" params={{ projectId: "p1" }}>
            People
          </Link>
        </nav>
        <main>
          <Outlet />
        </main>
      </>
    ),
    notFoundComponent: () => <h1>Not here</h1>,
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    staticData: { title: "projects" },
    component: () => <h1>Projects</h1>,
  });
  const people = createRoute({
    getParentRoute: () => root,
    path: "projects/$projectId/people",
    staticData: { title: "people" },
    component: () => <h1>People</h1>,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, people]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <IntlProvider locale="en" defaultLocale="en">
      <QueryClientProvider client={queryClient}>
        {/* biome-ignore lint/suspicious/noExplicitAny: a test router outside the app's Register. */}
        <RouterProvider router={router as any} />
      </QueryClientProvider>
    </IntlProvider>,
  );
}

describe("RouteTitle", () => {
  it("names the page and, on project routes, the project", async () => {
    setup("/");
    await waitFor(() => expect(document.title).toBe("Projects · Yggdrasil"));
    await userEvent.click(screen.getByRole("link", { name: "People" }));
    await waitFor(() => expect(document.title).toBe("People · Lung nodules · Yggdrasil"));
    // A client navigation moves focus to the new page's heading.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading")));
  });

  it("titles an unknown path as not found", async () => {
    setup("/no-such-page");
    await screen.findByText("Not here");
    await waitFor(() => expect(document.title).toBe("Page not found · Yggdrasil"));
  });
});
