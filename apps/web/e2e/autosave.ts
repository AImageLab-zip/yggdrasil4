/**
 * The autosave matrix (WP-51, WP-52; CLAUDE.md's autosave invariant): the ways work in progress
 * can be cut short. Each scenario makes a change and then (a) closes the page without
 * `beforeunload`, (b) crashes it, (c) works offline and reloads, (d) locks, (e) signs out,
 * (f) has its session revoked, or (g) is locked from a second tab, and comes back: the caller
 * then checks that the change is on screen and reaches the server.
 */
import { type BrowserContext, expect, type Page } from "@playwright/test";
import type { Account } from "./fresh.ts";
import { accountMenu, signInWithOtp, unlockWithRecoveryCode } from "./helpers.ts";

export const SCENARIOS = {
  a: "closing the page without beforeunload",
  b: "a crashed tab",
  c: "offline, then reloaded,",
  d: "Lock",
  e: "signing out",
  f: "an expired session",
  g: "a Lock in a second tab",
} as const;

export type Scenario = keyof typeof SCENARIOS;

export interface Place {
  readonly account: Account;
  /** The page's URL path (after signing in and unlocking). */
  readonly path: string;
  /** Waits until the place is ready to work in. */
  readonly ready: (page: Page) => Promise<void>;
}

/** Records page errors of every page of the context. */
export function watchErrors(context: BrowserContext): string[] {
  const errors: string[] = [];
  context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
  return errors;
}

/** Signs in, unlocks and opens the place. */
export async function enter(page: Page, place: Place): Promise<void> {
  await signInWithOtp(page, place.account.email);
  await unlockWithRecoveryCode(page, place.account.recoveryCode);
  await page.goto(place.path);
  await unlockInPlace(page, place);
}

/** Unlocks on the unlock screen a page shows in place (a new page load), then waits for it. */
export async function unlockInPlace(page: Page, place: Place): Promise<void> {
  await page.getByRole("textbox", { name: "Recovery code" }).fill(place.account.recoveryCode);
  await page.getByRole("button", { name: "Unlock with recovery code" }).click();
  await page.getByRole("button", { name: "Not now" }).click();
  await place.ready(page);
}

/** Opens the place in a new page load (the keys are locked there). */
export async function reopen(page: Page, place: Place): Promise<void> {
  await page.goto(place.path);
  await unlockInPlace(page, place);
}

/** About a second: what a device draft may take, a server save not. */
export const draftTime = (page: Page) => page.waitForTimeout(1200);

/**
 * Enters the place on `page`, makes `change` and interrupts it as `scenario` says; returns the
 * page the work came back on, ready. In (f) the session ends right after the change; `poke` then
 * makes a request (an ended session is only noticed then); it defaults to nothing, for changes
 * whose own save follows within seconds.
 */
export async function interrupt(
  scenario: Scenario,
  context: BrowserContext,
  page: Page,
  place: Place,
  change: (page: Page) => Promise<void>,
  poke: (page: Page) => Promise<void> = async () => {},
): Promise<Page> {
  await enter(page, place);
  switch (scenario) {
    case "a": {
      await change(page);
      await draftTime(page);
      await page.close({ runBeforeUnload: false });
      const next = await context.newPage();
      await reopen(next, place);
      return next;
    }
    case "b": {
      await change(page);
      await draftTime(page);
      const cdp = await context.newCDPSession(page);
      const crashed = page.waitForEvent("crash");
      void cdp.send("Page.crash").catch(() => {});
      await crashed;
      await page.close().catch(() => {});
      const next = await context.newPage();
      await reopen(next, place);
      return next;
    }
    case "c": {
      await context.setOffline(true);
      await change(page);
      await draftTime(page);
      await page.reload().catch(() => {});
      await context.setOffline(false);
      await reopen(page, place);
      return page;
    }
    case "d": {
      await change(page);
      await accountMenu(page, place.account.email, "Lock");
      await unlockInPlace(page, place);
      return page;
    }
    case "e": {
      await change(page);
      await accountMenu(page, place.account.email, "Sign out");
      await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
      await enter(page, place);
      return page;
    }
    case "f": {
      // The page's session ends right after the change; its next request meets a 401.
      await change(page);
      const signedOut = await place.account.session.api.POST("/v1/me/sessions/sign-out-others");
      expect(signedOut.response.status).toBe(204);
      await poke(page);
      await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible({
        timeout: 30_000,
      });
      await enter(page, place);
      return page;
    }
    case "g": {
      const second = await context.newPage();
      await second.goto("/");
      await unlockWithRecoveryCode(second, place.account.recoveryCode);
      await change(page);
      await accountMenu(second, place.account.email, "Lock");
      await expect(page.getByRole("textbox", { name: "Recovery code" })).toBeVisible();
      await second.close();
      await unlockInPlace(page, place);
      return page;
    }
  }
}
