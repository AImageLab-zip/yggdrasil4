import { expect, type Page, test } from "@playwright/test";
import { generateRecoveryCode, projectSafetyCode } from "@yggdrasil/crypto";
import { expectNoViolations } from "./axe.ts";
import { Account, FreshProject } from "./fresh.ts";
import {
  accountMenu,
  addVirtualAuthenticator,
  createUser,
  setUpKeys,
  signInWithOtp,
  uniqueEmail,
  unlockWithRecoveryCode,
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

/** The project's secret as a member's app decrypts it on the overview. */
async function expectSecret(page: Page, project: FreshProject): Promise<void> {
  const secret = page.locator('[data-guide="project-secret"]').filter({ hasText: "deid-uid" });
  await expect(secret.locator("code")).toHaveText(project.secret);
}

test("a rewritten history stays blocked whatever the code; the whole history clears it", async ({
  page,
}) => {
  const project = await FreshProject.create("reset");
  const member = await Account.create(uniqueEmail("reset-member"));
  await project.admit(member, "viewer");
  // The head the member's browser pins: an invitation the operator will rewrite.
  await project.invite(uniqueEmail("pending"));
  await signInWithOtp(page, member.email);
  await unlockWithRecoveryCode(page, member.recoveryCode, { trust: true });
  await page.getByRole("link", { name: project.title }).click();
  await expectSecret(page, project);

  // The operator rewrites the pinned head in the database: the browser stops the project.
  await project.forkHead();
  await page.reload();
  const alert = page.locator('[data-guide="log-alert"]');
  await expect(alert).toContainText("The server rewrote part of this project's signed history.");
  await expectNoViolations(page);

  await alert.getByRole("button", { name: "Reset trust for this project" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Reset trust for this project" });
  await dialog.getByRole("button", { name: /Admin$/ }).click();
  await page.getByRole("option", { name: project.admin.email }).click();
  await expectNoViolations(page);
  // What the admin's app shows for this member (Members → Safety code), computed the same way:
  // the project safety code over the root the admin pinned (YGG1 §15.1).
  const { x25519, ed25519 } = project.admin.identity;
  const root = Uint8Array.from(Buffer.from(await project.root(), "hex"));
  const code = await projectSafetyCode(
    root,
    { x25519: x25519.publicKey, ed25519: ed25519.publicKey },
    { x25519: member.identity.x25519.publicKey, ed25519: member.identity.ed25519.publicKey },
  );
  const field = dialog.getByRole("textbox", { name: /Safety code/ });
  const error = dialog.locator('[data-guide="reset-trust-error"]');
  // The code binds the project's first record only: the same genesis with another head is no
  // code's to clear (YGG1 1.3 §14.2, review finding R1-M1).
  await field.fill(code);
  await dialog.getByRole("button", { name: "Reset trust" }).click();
  await expect(error).toContainText("No safety code clears that");
  await expectNoViolations(page);

  // The operator stops rewriting: the whole history holds the pinned head again.
  await project.restoreHead();
  const wrong = code.replace(/\d$/, (d) => String((Number(d) + 1) % 10));
  await field.fill(wrong);
  await dialog.getByRole("button", { name: "Reset trust" }).click();
  await expect(error).toContainText("The codes differ");
  await field.fill(code);
  await dialog.getByRole("button", { name: "Reset trust" }).click();
  await expect(dialog).toBeHidden();

  // Trusted again: the alert is gone, the reset is recorded, and the secret decrypts.
  await expect(alert).toHaveCount(0);
  await expectSecret(page, project);
  await expect(page.locator('[data-guide="trust-resets"]')).toContainText(project.admin.email);
  await page.reload();
  await expectSecret(page, project);
});

/** How many index-cache parts this browser keeps for `projectId`. */
function cachedParts(page: Page, projectId: string): Promise<number> {
  return page.evaluate(
    (id) =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("ygg-index");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("parts")) {
            db.close();
            resolve(0);
            return;
          }
          const all = db.transaction("parts").objectStore("parts").getAll();
          all.onsuccess = () => {
            resolve(
              all.result.filter((part: { projectId: string }) => part.projectId === id).length,
            );
            db.close();
          };
          all.onerror = () => reject(all.error);
        };
      }),
    projectId,
  );
}

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "ct",
      plugin: "ygg.volume@1",
      name: "CT",
      formats: ["dicom"],
      deid: { profile: "ps3.15-basic" },
      layout: "stack",
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [],
});

test("a project the member was removed from keeps only revision floors in the index cache", async ({
  page,
}) => {
  const { project, sites } = await FreshProject.createActive("left", MANIFEST, ["Modena"]);
  await project.createSeries(sites.get("Modena") ?? "", "LEFT-001", "ct", "ygg.volume@1");
  const member = await Account.create(uniqueEmail("leaving"));
  await project.admit(member, "viewer");
  await signInWithOtp(page, member.email);
  await unlockWithRecoveryCode(page, member.recoveryCode, { trust: true });
  await page.getByRole("link", { name: project.title }).click();
  await page.locator('[data-guide="project-workspace"]').click();
  await expect(page.locator('[data-guide="worklist-patient"]')).toHaveCount(1);
  await expect.poll(() => cachedParts(page, project.id)).toBeGreaterThan(0);

  await project.remove(member);
  // The next visit answers 404: the browser says it forgot the project, and the cache is one
  // snapshot of the revision floors alone (review finding G2-M4).
  await page.goto(`/projects/${project.id}`);
  await expect(page.locator('[data-guide="project-not-found"]')).toBeVisible();
  await expect(page.locator('[data-guide="project-forgotten"]')).toBeVisible();
  expect(await cachedParts(page, project.id)).toBe(1);
});
