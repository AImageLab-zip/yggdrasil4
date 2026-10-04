import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** axe with the WCAG 2.2 A/AA tags, in the light and the dark theme. */
export async function expectNoViolations(page: Page) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    // Switching schemes starts colour transitions; axe must see the settled colours.
    // A cancelled animation rejects `finished`; it has settled all the same.
    await page.evaluate(() =>
      Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
    );
    // React Aria's visually hidden live announcer keeps "pending" announcements for a few seconds;
    // they point at the button that started them, which may have unmounted since.
    const { violations } = await new AxeBuilder({ page })
      .withTags(WCAG)
      .exclude("[data-live-announcer]")
      .analyze();
    const summary = violations.flatMap((v) =>
      v.nodes.map(
        (n) => `${v.id}: ${n.failureSummary?.split("\n").at(-1)?.trim()} @ ${n.html.slice(0, 120)}`,
      ),
    );
    expect(summary, colorScheme).toEqual([]);
  }
}
