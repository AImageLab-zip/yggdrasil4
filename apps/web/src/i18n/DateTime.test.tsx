import { cleanup, render, screen } from "@testing-library/react";
import { createIntl, IntlProvider } from "react-intl";
import { afterEach, describe, expect, it } from "vitest";
import { DateTime, formatDateTime } from "./DateTime.tsx";
import { FORMAT_LOCALES } from "./index.ts";

afterEach(() => {
  cleanup();
});

const intl = createIntl({ locale: FORMAT_LOCALES.en, timeZone: "UTC" });
const at = Date.parse("2026-11-19T12:25:00Z");

describe("formatDateTime", () => {
  it("formats a date, a date and time, and a relative time within a day", () => {
    expect(formatDateTime(intl, at, "date")).toBe("19 Nov 2026");
    expect(formatDateTime(intl, at, "dateTime")).toBe("19 Nov 2026, 12:25");
    expect(formatDateTime(intl, at, "relative", at + 5 * 60_000)).toBe("5 minutes ago");
    expect(formatDateTime(intl, at, "relative", at + 3 * 3_600_000)).toBe("3 hours ago");
    expect(formatDateTime(intl, at, "relative", at + 2 * 86_400_000)).toBe("19 Nov 2026");
  });

  it("follows the interface language: British English or Italian of Italy", () => {
    const italian = createIntl({ locale: FORMAT_LOCALES.it, timeZone: "UTC" });
    expect(formatDateTime(italian, at, "date")).toBe("19 nov 2026");
    expect(formatDateTime(italian, at, "dateTime")).toBe("19 nov 2026, 12:25");
  });
});

describe("DateTime", () => {
  it("renders a time element with its ISO value and the full date as tooltip", () => {
    render(
      <IntlProvider locale={FORMAT_LOCALES.en} timeZone="UTC">
        <DateTime value="2026-11-19T12:25:00Z" mode="date" />
      </IntlProvider>,
    );
    const time = screen.getByText("19 Nov 2026");
    expect(time.tagName).toBe("TIME");
    expect(time.getAttribute("datetime")).toBe("2026-11-19T12:25:00.000Z");
    expect(time.getAttribute("title")).toContain("19 November 2026");
  });
});
