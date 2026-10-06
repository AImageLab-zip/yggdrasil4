import { expect, type Page, test } from "@playwright/test";
import { generateRecoveryCode } from "@yggdrasil/crypto";
import {
  accountMenu,
  addVirtualAuthenticator,
  createUser,
  setUpKeys,
  signInWithOtp,
  uniqueEmail,
  writeDownRecoveryCode,
} from "./helpers.ts";

const projects = (page: Page) => page.getByRole("heading", { name: "Projects" });
const unlockScreen = (page: Page) => page.getByRole("heading", { name: "Unlock your keys" });

/** Calls a key operation in the page's own crypto worker; resolves to its error code or "ok". */
function tryKeyOperation(page: Page): Promise<string> {
  return page.evaluate(async () => {
    // The dev server serves the module the app already loaded, so this is the same worker.
    const keys = await import(/* @vite-ignore */ `${"/src/crypto/keys.ts"}`);
    const me = await (await fetch("/v1/me")).json();
    const bundle = await keys.latestBundle(
      { fetchQuery: (options: { queryFn: () => unknown }) => options.queryFn() },
      me.id,
    );
    try {
      await keys.keyWorker().newRecoveryCode(bundle);
      return "ok";
    } catch (error) {
      return (error as { code: string }).code;
    }
  });
}

test("first-run setup with a PRF passkey; a reload unlocks with the device key", async ({
  page,
}) => {
  await addVirtualAuthenticator(page);
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  await setUpKeys(page, { passkey: true });

  await accountMenu(page, email, "Security");
  const slots = page.locator('[data-guide="key-slot"]');
  await expect(slots).toHaveCount(3);
  const kinds = await slots.evaluateAll((items) => items.map((i) => i.getAttribute("data-kind")));
  expect(kinds.sort()).toEqual(["device", "passkey-prf", "recovery"]);
  await expect(slots.filter({ hasText: "This device" })).toHaveAttribute("data-kind", "device");
  await expect(page.locator('[data-guide="identity-fingerprint"]')).toHaveText(
    /^([0-9a-f]{4} ){15}[0-9a-f]{4}$/,
  );

  await page.goto("/");
  await expect(projects(page)).toBeVisible();
  await page.reload();
  await expect(projects(page)).toBeVisible();
  await expect(unlockScreen(page)).not.toBeVisible();
  expect(await tryKeyOperation(page)).toBe("ok");
});

test("a fresh browser unlocks with the recovery code and rejects a wrong one", async ({
  browser,
  page,
}) => {
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  const code = await setUpKeys(page);

  const context = await browser.newContext();
  const other = await context.newPage();
  await signInWithOtp(other, email);
  await expect(unlockScreen(other)).toBeVisible();
  // Only the recovery code is available here: no device key, no passkey slot.
  await expect(other.getByRole("button", { name: "Unlock with this device" })).toHaveCount(0);
  await expect(other.getByRole("button", { name: "Unlock with passkey" })).toHaveCount(0);

  const field = other.getByRole("textbox", { name: "Recovery code" });
  const submit = other.getByRole("button", { name: "Unlock with recovery code" });
  await field.fill(generateRecoveryCode());
  await submit.click();
  await expect(other.getByText("Wrong recovery code.")).toBeVisible();
  await field.fill("these are not the twenty four words");
  await submit.click();
  await expect(other.getByText("Not a valid recovery code.", { exact: false })).toBeVisible();
  await expect(unlockScreen(other)).toBeVisible();

  await field.fill(code.toUpperCase());
  await submit.click();
  await expect(other.getByRole("heading", { name: "Trust this device?" })).toBeVisible();
  await other.getByRole("button", { name: "Not now" }).click();
  await expect(projects(other)).toBeVisible();

  // Untrusted: nothing is kept, so a reload asks again.
  await other.reload();
  await expect(unlockScreen(other)).toBeVisible();
  await context.close();
});

test("after Lock, key operations fail until the keys are unlocked again", async ({ page }) => {
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  await setUpKeys(page);
  expect(await tryKeyOperation(page)).toBe("ok");

  await accountMenu(page, email, "Lock");
  await expect(unlockScreen(page)).toBeVisible();
  expect(await tryKeyOperation(page)).toBe("locked");

  // A trusted device still unlocks, but only when asked to.
  await page.getByRole("button", { name: "Unlock with this device" }).click();
  await expect(projects(page)).toBeVisible();
  expect(await tryKeyOperation(page)).toBe("ok");
});

test("a passkey unlocks an untrusted browser, from sign-in or from the unlock screen", async ({
  page,
}) => {
  await addVirtualAuthenticator(page);
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  await setUpKeys(page, { passkey: true, trustDevice: false });

  // The sign-in ceremony also evaluates PRF: no second prompt.
  await accountMenu(page, email, "Sign out");
  await expect(page).toHaveURL("/sign-in");
  await page.getByRole("button", { name: "Sign in with passkey" }).click();
  await expect(page.getByRole("heading", { name: "Trust this device?" })).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(projects(page)).toBeVisible();

  await accountMenu(page, email, "Lock");
  await expect(unlockScreen(page)).toBeVisible();
  await page.getByRole("button", { name: "Unlock with passkey" }).click();
  await page.getByRole("button", { name: "Trust this device" }).click();
  await expect(projects(page)).toBeVisible();

  await page.reload();
  await expect(projects(page)).toBeVisible();
});

test("a session from an email code cannot replace the keys; the trusted browser still unlocks", async ({
  browser,
  page,
}) => {
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  await setUpKeys(page);

  // A mailbox thief signs in elsewhere and sends junk under the same public keys.
  const context = await browser.newContext();
  const thief = await context.newPage();
  await signInWithOtp(thief, email);
  await expect(unlockScreen(thief)).toBeVisible();
  const statuses = await thief.evaluate(async () => {
    const { keyGeneration: _, updatedAt, ...keys } = await (await fetch("/v1/me/keys")).json();
    const junk = (length: number) =>
      btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(length))));
    const body = {
      ...keys,
      bundle: junk(105),
      slots: keys.slots.map((slot: { kind: string }) => ({
        ...slot,
        wrapped: junk(slot.kind === "device" ? 61 : 73),
      })),
      previous: updatedAt,
    };
    const put = async (extra: object) => {
      const response = await fetch("/v1/me/keys", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, ...extra }),
      });
      return `${response.status} ${(await response.json()).type}`;
    };
    return [await put({}), await put({ signature: junk(64) })];
  });
  expect(statuses).toEqual([
    "422 urn:ygg:problem:keys-proof-required",
    "403 urn:ygg:problem:keys-proof-invalid",
  ]);
  await context.close();

  await page.reload();
  await expect(projects(page)).toBeVisible();
  expect(await tryKeyOperation(page)).toBe("ok");
});

test("a new recovery code replaces the old one, and the dialog says what that does not undo", async ({
  browser,
  page,
}) => {
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  const oldCode = await setUpKeys(page);

  await accountMenu(page, email, "Security");
  await page.locator('[data-guide="security-new-recovery"]').click();
  const dialog = page.getByRole("dialog", { name: "New recovery code" });
  await expect(dialog).toContainText(
    "Copies of your encrypted keys made before (server backups) still open with it",
  );
  const newCode = await writeDownRecoveryCode(page);
  await expect(page.getByText("New recovery code saved; the old one is removed")).toBeVisible();
  await expect(page.locator('[data-guide="key-slot"][data-kind="recovery"]')).toHaveCount(1);

  const context = await browser.newContext();
  const other = await context.newPage();
  await signInWithOtp(other, email);
  const field = other.getByRole("textbox", { name: "Recovery code" });
  const submit = other.getByRole("button", { name: "Unlock with recovery code" });
  await field.fill(oldCode);
  await submit.click();
  await expect(other.getByText("Wrong recovery code.")).toBeVisible();
  await field.fill(newCode);
  await submit.click();
  await other.getByRole("button", { name: "Not now" }).click();
  await expect(projects(other)).toBeVisible();
  await context.close();
});

test("a device key whose slot is gone is kept until the user forgets it", async ({
  browser,
  page,
}) => {
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  const code = await setUpKeys(page);

  // Another browser removes this one's device slot.
  const context = await browser.newContext();
  const other = await context.newPage();
  await signInWithOtp(other, email);
  await other.getByRole("textbox", { name: "Recovery code" }).fill(code);
  await other.getByRole("button", { name: "Unlock with recovery code" }).click();
  await other.getByRole("button", { name: "Not now" }).click();
  await accountMenu(other, email, "Security");
  await other
    .locator('[data-guide="key-slot"][data-kind="device"]')
    .getByRole("button", { name: "Remove" })
    .click();
  await other
    .getByRole("alertdialog", { name: "Remove this way to unlock?" })
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(other.locator('[data-guide="key-slot"][data-kind="device"]')).toHaveCount(0);
  await context.close();

  // This browser no longer unlocks by itself; it says why and offers to forget its key.
  await page.reload();
  await expect(unlockScreen(page)).toBeVisible();
  await expect(
    page.getByText("This browser holds a device key that your keys no longer list."),
  ).toBeVisible();
  await page.locator('[data-guide="unlock-forget-device"]').click();
  await expect(page.locator('[data-guide="unlock-forget-device"]')).toHaveCount(0);
  await page.getByRole("textbox", { name: "Recovery code" }).fill(code);
  await page.getByRole("button", { name: "Unlock with recovery code" }).click();
  // Without a device key, unlocking offers to trust the device again.
  await expect(page.getByRole("heading", { name: "Trust this device?" })).toBeVisible();
});

test("sign out everywhere else ends the other sessions only", async ({ browser, page }) => {
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  await setUpKeys(page);
  const context = await browser.newContext();
  const other = await context.newPage();
  await signInWithOtp(other, email);
  await expect(unlockScreen(other)).toBeVisible();

  await accountMenu(page, email, "Security");
  await page.locator('[data-guide="security-sign-out-others"]').click();
  await expect(page.getByText("Every other session is signed out")).toBeVisible();

  await other.reload();
  await expect(other).toHaveURL(/\/sign-in/);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Security" })).toBeVisible();
  await context.close();
});
