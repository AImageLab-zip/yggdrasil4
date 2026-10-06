/** The production stack under test, as `deploy/smoke.sh` describes it in the environment. */
import type { Page } from "@playwright/test";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; run the suite through deploy/smoke.sh`);
  return value;
}

export const smoke = {
  appUrl: required("YGG_E2E_WEB_URL"),
  s3Url: required("YGG_SMOKE_S3_URL"),
  siteUrl: required("YGG_SMOKE_SITE_URL"),
  httpUrl: required("YGG_SMOKE_HTTP_URL"),
  version: required("YGG_SMOKE_VERSION"),
};

/**
 * Records every CSP violation of `page`: `securitypolicyviolation` events of the document and the
 * console's "Refused to …" reports, which also cover workers. Returns the list, filled as the page
 * runs.
 */
export function recordCspViolations(page: Page): string[] {
  const violations: string[] = [];
  page.on("console", (message) => {
    const text = message.text();
    if (/Content Security Policy|Refused to/i.test(text)) violations.push(text);
  });
  page.on("worker", (worker) => {
    worker.on("console", (message) => {
      const text = message.text();
      if (/Content Security Policy|Refused to/i.test(text)) violations.push(`worker: ${text}`);
    });
  });
  page.on("pageerror", (error) => {
    if (/Content Security Policy|Refused to/i.test(error.message)) violations.push(error.message);
  });
  void page.exposeFunction("__yggCspViolation", (report: string) => violations.push(report));
  void page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      const report = `${event.effectiveDirective} blocked ${event.blockedURI} (${event.sourceFile}:${event.lineNumber})`;
      (globalThis as unknown as { __yggCspViolation: (r: string) => void }).__yggCspViolation(
        report,
      );
    });
  });
  return violations;
}
