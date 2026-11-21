import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { IntlProvider } from "react-intl";
import { afterEach, expect, test } from "vitest";
import { instanceQuery } from "../api/instance.ts";
import { build, sourceLink } from "../build.ts";
import { messages } from "../i18n/index.ts";
import { Footer, securityReportUrl } from "./Footer.tsx";

afterEach(() => {
  cleanup();
});

test("the footer: version, docs, legal texts, source and security reporting", () => {
  const client = new QueryClient();
  client.setQueryData(instanceQuery.queryKey, {
    siteUrl: "https://site.example",
    termsUrl: "https://site.example/terms/",
    privacyUrl: "https://site.example/privacy/",
  } as never);
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en" messages={messages}>
        <Footer />
      </IntlProvider>
    </QueryClientProvider>,
  );
  expect(screen.getByText(build.version)).toBeTruthy();
  const href = (name: RegExp) => screen.getByRole("link", { name }).getAttribute("href");
  expect(href(/^Docs/)).toBe("https://site.example/docs/");
  expect(href(/^Privacy/)).toBe("https://site.example/privacy/");
  expect(href(/^Terms/)).toBe("https://site.example/terms/");
  expect(href(/^Source code/)).toBe(sourceLink(build));
  expect(href(/^Report a security issue/)).toBe(securityReportUrl(build.sourceUrl));
  expect(securityReportUrl("https://github.com/o/r")).toBe(
    "https://github.com/o/r/security/advisories/new",
  );
});
