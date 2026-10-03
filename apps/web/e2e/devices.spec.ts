import { expect, test } from "@playwright/test";
import { createUser, signInWithOtp, uniqueEmail } from "./helpers.ts";

test("revoking another session signs that browser out", async ({ browser }) => {
  const email = createUser(uniqueEmail());
  const first = await browser.newContext();
  const second = await browser.newContext();
  const a = await first.newPage();
  const b = await second.newPage();
  await signInWithOtp(a, email);
  await expect(a.getByRole("heading", { name: "Set up your keys" })).toBeVisible();
  await signInWithOtp(b, email);
  await expect(b.getByRole("heading", { name: "Set up your keys" })).toBeVisible();

  await a.goto("/devices");
  const devices = a.locator('[data-guide="device"]');
  await expect(devices).toHaveCount(2);
  await devices
    .filter({ hasNot: a.getByText("This device") })
    .getByRole("button", { name: "Revoke" })
    .click();
  await expect(a.getByText("Device signed out")).toBeVisible();
  await expect(devices).toHaveCount(1);

  // B's next request fails, the refresh is refused, and B lands on sign-in.
  await b.getByRole("button", { name: email }).click();
  await b.getByRole("menuitem", { name: "Devices" }).click();
  await expect(b).toHaveURL(/\/sign-in\?redirect=/);
  await expect(b.getByRole("heading", { name: "Sign in" })).toBeVisible();

  await first.close();
  await second.close();
});
