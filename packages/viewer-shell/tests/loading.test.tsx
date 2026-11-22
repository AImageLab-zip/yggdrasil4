import { render, screen } from "@testing-library/react";
import { IntlProvider } from "react-intl";
import { describe, expect, test } from "vitest";
import { quipMessages, ViewerSpinner } from "../src/index.ts";

describe("viewer loading quips", () => {
  const messages = Object.values(quipMessages);

  test("at least a hundred distinct lines, each its own message", () => {
    expect(messages.length).toBeGreaterThanOrEqual(100);
    expect(new Set(messages.map((message) => message.id)).size).toBe(messages.length);
    expect(new Set(messages.map((message) => message.defaultMessage)).size).toBe(messages.length);
    for (const message of messages) {
      expect(message.id).toMatch(/^loading\.quip\.q\d{3}$/);
      // Claude's "working" style: a short line that trails off.
      expect(message.defaultMessage).toMatch(/…$/);
    }
  });

  test("a viewer's spinner shows a quip, hidden from screen readers, which hear the label", () => {
    render(
      <IntlProvider locale="en">
        <ViewerSpinner label="Loading the volume…" />
      </IntlProvider>,
    );
    expect(screen.getByRole("status").textContent).toBe("Loading the volume…");
    const quip = document.querySelector('[data-part="quip"]');
    expect(quip?.getAttribute("aria-hidden")).toBe("true");
    expect(messages.map((message) => message.defaultMessage)).toContain(quip?.textContent);
  });
});
