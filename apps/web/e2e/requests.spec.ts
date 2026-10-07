import { type Browser, expect, type Page, test } from "@playwright/test";
import { ok, Session } from "../../../scripts/seed/client.ts";
import { expectNoViolations } from "./axe.ts";
import { API_PORT, WEB_URL } from "./env.ts";
import { FreshProject } from "./fresh.ts";
import {
  expectLegalLinks,
  readMail,
  readOtp,
  setUpKeys,
  signInAsSuperadmin,
  signInWithOtp,
  uniqueEmail,
} from "./helpers.ts";

// The public request form, the console's requests inbox and its users pages (WP-33b). Every
// person has a browser context of their own; requests and accounts are fresh per test.

/** Letters only, so a title never holds the eight digits that `readOtp` takes for a code. */
function letters(n = 10): string {
  return Array.from({ length: n }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join("");
}

async function newPage(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage();
}

/** Submits a request from Node as the form does: a verify-email code, then the request. */
async function submitRequest(email: string, title: string): Promise<string> {
  const session = new Session(`http://127.0.0.1:${API_PORT}`, WEB_URL);
  const asked = new Date(Date.now() - 1000);
  const sent = await session.api.POST("/v1/auth/otp", { body: { email, purpose: "verify-email" } });
  expect(sent.response.status).toBe(202);
  const code = await readOtp(email, asked);
  const verified = ok(
    await session.api.POST("/v1/auth/otp/verify", {
      body: { email, code, purpose: "verify-email" },
    }),
    "verifying the requester's address",
  );
  if (verified.purpose !== "verify-email") throw new Error("unexpected verification purpose");
  const receipt = ok(
    await session.api.POST("/v1/project-requests", {
      body: {
        verificationToken: verified.verificationToken,
        requesterName: "Ada Requester",
        institution: "E2E Institute",
        projectTitle: title,
        summary: "Annotate synthetic scans.",
        modalities: ["CT"],
        dataVolume: "10 patients",
        annotators: 2,
        ethics: "pending",
        duration: "6 months",
        support: "hosted",
      },
    }),
    "submitting a project request",
  );
  return receipt.id;
}

/** A link of the console's section nav (pages also link back to their section). */
const consoleNav = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Console sections" }).getByRole("link", { name });

/** The inbox filtered down to `title`, then that request's page. */
async function openRequest(page: Page, title: string): Promise<void> {
  await consoleNav(page, "Requests").click();
  await page.getByRole("searchbox", { name: "Filter by title, name or email" }).fill(title);
  const row = page.locator('[data-guide="console-request-row"]', { hasText: title });
  await expect(row).toHaveCount(1);
  await row.getByRole("link", { name: title }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
}

const requestStatus = (page: Page) =>
  page.locator('[data-guide="console-request"] [data-guide="request-status"]');

test("a request is approved and its requester sets the project up", async ({ browser, page }) => {
  test.setTimeout(150_000);
  const email = uniqueEmail("requester");
  const title = `E2E request ${letters()}`;

  // The public form, signed out.
  const requester = await newPage(browser);
  await requester.goto("/sign-in");
  await requester.getByRole("link", { name: "Request a project" }).click();
  await expect(requester).toHaveURL("/request");
  await expect(requester.getByRole("heading", { name: "Request a project" })).toBeVisible();
  await expectNoViolations(requester);

  await requester.getByRole("textbox", { name: "Your name" }).fill("Ada Requester");
  await requester.getByRole("textbox", { name: "Institution" }).fill("E2E Institute");
  await requester.getByRole("textbox", { name: "Email" }).fill(email);
  await requester.getByRole("textbox", { name: "Project title" }).fill(title);
  await requester
    .getByRole("textbox", { name: "Project summary" })
    .fill("Segment liver lesions on synthetic CT.");
  const modalities = requester.locator('[data-guide="request-modalities"]');
  // React Aria checkboxes and radios: the label takes the click for the hidden input.
  await modalities.getByText("CT", { exact: true }).click();
  await modalities.getByText("MR", { exact: true }).click();
  await expect(requester.getByRole("checkbox", { name: "MR" })).toBeChecked();
  await requester.getByRole("textbox", { name: "Other modalities or formats" }).fill("Ultrasound");
  await requester.getByRole("textbox", { name: "Estimated data volume" }).fill("40 patients");
  await requester.getByRole("textbox", { name: "Number of annotators" }).fill("3");
  await requester.locator('[data-guide="request-ethics"]').getByText("Under review").click();
  await requester.getByRole("textbox", { name: "Expected duration" }).fill("18 months");
  await requester
    .locator('[data-guide="request-support"]')
    .getByText("A project hosted on this instance")
    .click();
  await expect(requester.locator('[data-guide="request-responsibility"]')).toContainText(
    "responsible for the data they upload",
  );
  // Next to it: sending accepts the terms of use; both legal texts are linked (WP-54).
  const terms = requester.locator('[data-guide="request-terms"]');
  await expect(terms).toContainText("Sending this request accepts the terms of use");
  await expectLegalLinks(terms);
  await expectLegalLinks(requester.locator("footer"));
  await expectNoViolations(requester);

  const asked = new Date(Date.now() - 1000);
  await requester.getByRole("button", { name: "Verify email and continue" }).click();
  await expect(requester.getByText(`An 8-digit code is on its way to ${email}`)).toBeVisible();
  await expectNoViolations(requester);
  await requester.getByRole("textbox", { name: "Code" }).fill(await readOtp(email, asked));
  await expect(requester.getByRole("heading", { name: "Request sent" })).toBeVisible();
  await expect(requester.locator('[data-guide="request-sent"]')).toContainText(email);
  await expectNoViolations(requester);

  // The superadmin finds it in the inbox and approves it.
  await signInAsSuperadmin(page);
  await consoleNav(page, "Requests").click();
  await expect(page.getByRole("heading", { name: "Project requests" })).toBeVisible();
  await page.getByRole("searchbox", { name: "Filter by title, name or email" }).fill(title);
  await expect(page.locator('[data-guide="console-request-row"]')).toHaveCount(1);
  await expectNoViolations(page);
  await openRequest(page, title);
  await expect(requestStatus(page)).toHaveText("Pending");
  await expect(page.locator('[data-guide="console-request-email"]')).toHaveText(email);
  await expect(page.locator('[data-guide="console-request"]')).toContainText("CT, MR, Ultrasound");
  await expectNoViolations(page);

  await page.getByRole("button", { name: "Approve" }).click();
  const dialog = page.getByRole("dialog", { name: "Approve this request?" });
  const slug = title.toLowerCase().replaceAll(" ", "-");
  await expect(dialog.getByRole("textbox", { name: "Slug" })).toHaveValue(slug);
  await expect(dialog.getByRole("textbox", { name: "Project title" })).toHaveValue(title);
  await expectNoViolations(page);
  await dialog.getByRole("button", { name: "Approve and invite" }).click();
  await expect(dialog).toBeHidden();
  await expect(requestStatus(page)).toHaveText("Approved");
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await page.getByRole("link", { name: "Open in the console" }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(
    page.locator('[data-guide="console-project"] [data-guide="project-status"]'),
  ).toHaveText("Shell");

  // The requester is invited, signs in, sets up keys and opens the wizard.
  const invitation = await readMail(email, /^Invitation to /, asked);
  expect(invitation).toContain(title);
  await signInWithOtp(requester, email);
  await setUpKeys(requester);
  const card = requester.locator("li").filter({ hasText: title });
  await card.locator('[data-guide="project-setup"]').click();
  await expect(requester.getByRole("heading", { name: `Set up ${title}` })).toBeVisible();
  await requester.context().close();
});

test("asking for details and declining email the requester", async ({ page }) => {
  test.setTimeout(120_000);
  const email = uniqueEmail("requester");
  const title = `E2E decline ${letters()}`;
  await submitRequest(email, title);
  await signInAsSuperadmin(page);
  await openRequest(page, title);

  const before = new Date(Date.now() - 1000);
  await page.getByRole("button", { name: "Ask for details" }).click();
  const ask = page.getByRole("dialog", { name: "Ask for details" });
  await expect(ask.getByRole("button", { name: "Send message" })).toBeDisabled();
  await ask.getByRole("textbox", { name: "Message" }).fill("How many sites take part?");
  await expectNoViolations(page);
  await ask.getByRole("button", { name: "Send message" }).click();
  await expect(ask).toBeHidden();
  await expect(requestStatus(page)).toHaveText("Details requested");
  await expect(page.locator('[data-guide="console-request"]')).toContainText(
    "How many sites take part?",
  );
  expect(await readMail(email, /^More details needed: /, before)).toContain(
    "How many sites take part?",
  );

  await page.getByRole("button", { name: "Decline" }).click();
  const decline = page.getByRole("alertdialog", { name: "Decline this request?" });
  await decline.getByRole("textbox", { name: "Message (optional)" }).fill("Out of scope.");
  await expectNoViolations(page);
  await decline.getByRole("button", { name: "Decline request" }).click();
  await expect(decline).toBeHidden();
  await expect(requestStatus(page)).toHaveText("Declined");
  await expect(page.locator('[data-guide="console-request-actions"]')).toHaveCount(0);
  expect(await readMail(email, /^Project request declined: /, before)).toContain("Out of scope.");

  // Closed requests leave the default (open) view.
  await consoleNav(page, "Requests").click();
  await page.getByRole("searchbox", { name: "Filter by title, name or email" }).fill(title);
  await expect(page.getByText("No requests match.")).toBeVisible();
  await page.getByRole("button", { name: /Show$/ }).click();
  await page.getByRole("option", { name: "Declined" }).click();
  await expect(page.locator('[data-guide="console-request-row"]', { hasText: title })).toHaveCount(
    1,
  );
});

test("a superadmin suspends, reinstates and resets an account", async ({ page }) => {
  test.setTimeout(150_000);
  const project = await FreshProject.create("users");
  const { email, session } = project.admin;
  const superadmin = await signInAsSuperadmin(page);

  await consoleNav(page, "Users").click();
  await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search by email" }).fill(email);
  const row = page.locator('[data-guide="console-user-row"]');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Set (identity 1)");
  await expectNoViolations(page);
  await row.getByRole("link", { name: email }).click();
  await expect(page.getByRole("heading", { name: email })).toBeVisible();
  const status = page.locator('[data-guide="console-user"] [data-guide="user-status"]');
  await expect(status).toHaveText("Active");
  await expect(page.locator('[data-guide="console-user-project"]')).toContainText(project.title);
  await expectNoViolations(page);
  for (const tab of ["Passkeys", "Sign-in history"]) {
    await page.getByRole("tab", { name: tab }).click();
    await expect(page.getByRole("tabpanel")).toBeVisible();
    await expectNoViolations(page);
  }
  await expect(page.locator('[data-guide="console-user-session"]').first()).toContainText(
    "Email code",
  );

  // Suspension ends the account's sessions; reinstating lets it sign in again.
  await page.getByRole("button", { name: "Suspend" }).click();
  const suspend = page.getByRole("alertdialog", { name: "Suspend this account?" });
  await expectNoViolations(page);
  await suspend.getByRole("button", { name: "Suspend account" }).click();
  await expect(suspend).toBeHidden();
  await expect(status).toHaveText("Suspended");
  expect((await session.api.GET("/v1/me")).response.status).toBe(401);
  await page.getByRole("button", { name: "Reinstate" }).click();
  await page
    .getByRole("dialog", { name: "Reinstate this account?" })
    .getByRole("button", { name: "Reinstate account" })
    .click();
  await expect(status).toHaveText("Active");

  // The identity reset explains the re-share, then the membership waits for the key.
  await page.getByRole("button", { name: "Reset identity" }).click();
  const reset = page.getByRole("alertdialog", { name: "Reset this account's identity?" });
  await expect(reset.locator('[data-guide="console-reset-reshare"]')).toContainText(
    "Their membership of 1 project then waits for the key",
  );
  await expectNoViolations(page);
  await reset.getByRole("button", { name: "Reset identity" }).click();
  await expect(reset).toBeHidden();
  await expect(page.locator('[data-guide="console-user-keys"]')).toHaveText("Not set");
  await page.getByRole("tab", { name: "Projects" }).click();
  await expect(page.locator('[data-guide="console-user-project"]')).toContainText(
    "Waiting for the key",
  );
  await expect(page.getByRole("button", { name: "Reset identity" })).toBeDisabled();

  // A superadmin cannot act on their own account here.
  await consoleNav(page, "Users").click();
  await page.getByRole("searchbox", { name: "Search by email" }).fill(superadmin);
  await page
    .locator('[data-guide="console-user-row"]')
    .getByRole("link", { name: superadmin })
    .click();
  await expect(page.locator('[data-guide="console-user-own"]')).toBeVisible();
  await expect(page.locator('[data-guide="console-user-actions"]')).toHaveCount(0);
});

test("an instance that takes no requests hides the form", async ({ page }) => {
  // The server answers `projectRequests: false` when YGG_PROJECT_REQUESTS is off (pytest covers
  // the server side); here the app's reaction to it.
  await page.route("**/v1/instance", (route) =>
    route.fulfill({ json: { projectRequests: false, termsUrl: null, privacyUrl: null } }),
  );
  await page.goto("/sign-in");
  await expect(page.getByRole("button", { name: "Send code" })).toBeVisible();
  await expect(page.locator('[data-guide="sign-in-request"]')).toHaveCount(0);
  // Without a landing site (YGG_SITE_URL unset) there are no legal texts to link (WP-54).
  await expect(page.locator('[data-guide="legal-links"]')).toHaveCount(0);
  await page.goto("/request");
  await expect(page.getByRole("heading", { name: "No project requests here" })).toBeVisible();
  await expect(page.locator('[data-guide="request-form"]')).toHaveCount(0);
  await expectNoViolations(page);
});
