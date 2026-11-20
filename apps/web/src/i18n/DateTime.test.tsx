import { cleanup, render, screen } from "@testing-library/react";
import { createIntl, IntlProvider } from "react-intl";
import { afterEach, describe, expect, it } from "vitest";
import { DateTime, formatDateTime } from "./DateTime.tsx";

afterEach(() => {
  cleanup();
});

const intl = createIntl({ locale: "en", timeZone: "UTC" });
const at = Date.parse("2026-11-19T12:25:00Z");

describe("formatDateTime", () => {
  it("formats a date, a date and time, and a relative time within a day", () => {
    expect(formatDateTime(intl, at, "date")).toBe("Nov 19, 2026");
    expect(formatDateTime(intl, at, "dateTime")).toBe("Nov 19, 2026, 12:25 PM");
    expect(formatDateTime(intl, at, "relative", at + 5 * 60_000)).toBe("5 minutes ago");
    expect(formatDateTime(intl, at, "relative", at + 3 * 3_600_000)).toBe("3 hours ago");
    expect(formatDateTime(intl, at, "relative", at + 2 * 86_400_000)).toBe("Nov 19, 2026");
  });
});

describe("DateTime", () => {
  it("renders a time element with its ISO value and the full date as tooltip", () => {
    render(
      <IntlProvider locale="en" timeZone="UTC">
        <DateTime value="2026-11-19T12:25:00Z" mode="date" />
      </IntlProvider>,
    );
    const time = screen.getByText("Nov 19, 2026");
    expect(time.tagName).toBe("TIME");
    expect(time.getAttribute("datetime")).toBe("2026-11-19T12:25:00.000Z");
    expect(time.getAttribute("title")).toContain("November 19, 2026");
  });
});
