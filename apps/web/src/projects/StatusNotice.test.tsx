import { cleanup, render, screen } from "@testing-library/react";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, test } from "vitest";
import { messages } from "../i18n/index.ts";
import { StatusNotice } from "./StatusNotice.tsx";

afterEach(() => {
  cleanup();
});

const show = (project: Parameters<typeof StatusNotice>[0]["project"]) =>
  render(
    <IntlProvider locale="en" messages={messages}>
      <StatusNotice project={project} />
    </IntlProvider>,
  );

describe("StatusNotice", () => {
  test("a suspended project says since when and why", () => {
    show({
      status: "suspended",
      statusChange: { since: "2026-11-02T10:00:00Z", note: "Quota exceeded." },
    });
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Suspended by the operator");
    expect(notice.textContent).toContain("Since Nov 2, 2026.");
    expect(notice.textContent).toContain("Reason: Quota exceeded.");
  });

  test("an active project shows nothing", () => {
    const { container } = show({ status: "active" });
    expect(container.textContent).toBe("");
  });
});
