import { cleanup, render, screen } from "@testing-library/react";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, test } from "vitest";
import { messages } from "../i18n/index.ts";
import { InLayout, RouteError } from "./RouteStates.tsx";

afterEach(cleanup);

function renderError(inLayout: boolean) {
  const error = new Error("Failed to fetch https://example.org/assets/Statistics-x.js");
  render(
    <IntlProvider locale="en" messages={messages}>
      <InLayout value={inLayout}>
        {/* biome-ignore lint/suspicious/noExplicitAny: the router's error props, unused here. */}
        <RouteError error={error} reset={() => {}} info={undefined as any} />
      </InLayout>
    </IntlProvider>,
  );
}

describe("RouteError", () => {
  test("a heading, a Reload button and the raw text behind Technical details", () => {
    renderError(false);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("This page failed to load");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(screen.getByText("Technical details").closest("details")?.open).toBe(false);
    expect(document.querySelectorAll("main")).toHaveLength(1);
  });

  test("inside the layout it adds no second main landmark", () => {
    renderError(true);
    expect(document.querySelectorAll("main")).toHaveLength(0);
  });
});
