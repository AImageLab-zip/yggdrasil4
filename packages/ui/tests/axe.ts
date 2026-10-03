import axe from "axe-core";
import { expect } from "vitest";

/**
 * Runs axe on the whole document, so content portalled by overlays is included. The `region` rule
 * is off because components render outside a page's landmarks here. jsdom cannot compute colour
 * contrast; `tokens.test.ts` checks the token pairs instead.
 */
export async function expectNoAxeViolations(): Promise<void> {
  const results = await axe.run(document.body, { rules: { region: { enabled: false } } });
  const violations = results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
  expect(violations).toEqual([]);
}
