/** The second sign-in step in the browser suite: an authenticator app, and pictures of the pages. */
import { createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, type Page } from "@playwright/test";

const SHOTS = process.env.YGG_SIGN_IN_SHOTS;

/** With `YGG_SIGN_IN_SHOTS`, the page as it is now, on a laptop and on a phone. */
export async function picture(
  page: Page,
  name: string,
  /** Off for a page that a phone does not show. */
  { phone = true } = {},
): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  // The axe sweep leaves the page in the other theme.
  await page.emulateMedia({ colorScheme: "light" });
  const before = page.viewportSize();
  for (const [size, width, height] of [
    ["laptop", 1366, 768],
    ["phone", 390, 844],
  ] as const) {
    if (size === "phone" && !phone) continue;
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${SHOTS}/${name}-${size}.png` });
  }
  if (before) await page.setViewportSize(before);
}

/** The code an authenticator app shows (RFC 6238), `steps` half-minutes from now. */
export function appCode(secret: string, steps = 0): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret.replace(/\s/g, "")]
    .map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from(bits.match(/.{8}/g)?.map((byte) => Number.parseInt(byte, 2)) ?? []);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + steps));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = (mac.at(-1) ?? 0) & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** The set-up, on the sign-in page or in the app. */
export const secondStepSetUp = (page: Page) => page.locator('[data-guide="second-step-setup"]');

/** Sets the second step up with an authenticator app, wherever the page offers it. */
export async function useApp(page: Page): Promise<{ secret: string; codes: string[] }> {
  await secondStepSetUp(page).locator('[data-guide="second-step-setup-app"]').click();
  const secret =
    (await page.locator('[data-guide="authenticator-secret"]').textContent())?.trim() ?? "";
  await picture(page, "setup-authenticator");
  // The step before, so the current code is still good at the next sign-in.
  await page.getByLabel("Code from the app").fill(appCode(secret, -1));
  await page.locator('[data-guide="authenticator-confirm"]').click();
  const shown = page.locator('[data-guide="recovery-codes"]');
  await expect(shown.getByRole("listitem")).toHaveCount(8);
  await picture(page, "setup-recovery-codes");
  const codes = await shown.getByRole("listitem").allTextContents();
  await page.locator('[data-guide="recovery-codes-kept"]').click();
  return { secret, codes };
}
