# WP-33b · Request form, requests inbox and users UI

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-15, WP-32b, WP-33
- **Spec:** §11 (step 1), §13 (requests inbox, users), §16 (request form); `docs/architecture.md` §6, §15 (deviation 6)

## Goal

The public "Request a project" form as an SPA route, and the console pages for requests and users. (Split from WP-33 at G1.)

## Inputs from earlier WPs

- WP-32b: the request, inbox and user endpoints, and the `verify-email` OTP flow. WP-33: the console frame and components. WP-15: the wizard a new admin opens.
- The sign-in page's code entry (`pages/SignIn.tsx`) is the pattern for the OTP step (WP-07).

## Scope

- **Public form:** `/request`, outside the signed-in guard, with the §16 fields and an OTP-verified email; a confirmation screen after submission. The terms of use are linked once they exist (spec §18 open item).
- **Requests inbox:** list, detail, approve, decline and ask for details.
- **Users:** search, suspend and reinstate, sign-in history, reset identity (with a confirmation that explains the re-share step).

## Out of scope

The landing page itself (WP-35).

## Acceptance

- E2E: submit a request → the superadmin approves it → the requester receives the invite, signs in and opens the wizard.
- axe reports zero violations on the form and the new console pages, both themes.
- `make check` is green.

## Handoff notes

**What exists** (`apps/web/src/pages/RequestProject.tsx`, `apps/web/src/admin/`, routes in `src/router.tsx`)

- **Public form:** `/request` (`requestRoute`, a child of the root route, outside `appRoute`'s guard; signed-in people may open it too). Sections "About you" (name, institution, email) and "The project" (title, summary, modalities as checkboxes plus a comma-separated "Other" field, data volume, annotators, ethics, duration, support), the responsibility statement of spec §16, then "Verify email and continue": `POST /v1/auth/otp {purpose: "verify-email"}` → code step (auto-submits at six digits, "Send a new code", "Edit the request") → `…/verify` → the token goes straight into `POST /v1/project-requests` → "Request sent" (focus moves to its heading). Modality checkbox values are fixed English strings (`CT`, `MR`, `PET`, `Radiography`, `Mammography`, `Dental`, `Photographs`, `NIfTI or NRRD volumes`) whatever the interface language; `requestedModalities` merges them with the typed ones (deduplicated, ≤30, ≤100 characters each). A token is reused for a resubmission (after a 429 or other refusal) only for the same address and with a minute left; `verification-invalid` drops it and the code step offers a new code. The sign-in page links to the form ("Need a project space? Request a project", `data-guide="sign-in-request"`), and the form links back to sign-in.
- **`admin/data.ts`:** `adminRequestsQuery` (all pages of 500, oldest first), `adminRequestQuery(id)`, `isOpen`, `filterRequests(requests, "open" | status | "all", text)`, `slugify` and `SLUG_PATTERN` (the server's slug rule), `approveRequest`, `askForDetails`, `declineRequest`; `adminUsersQuery({email, status})` (infinite, pages of 100, the server's substring search), `adminUserQuery(id)`, `setUserStatus`, `resetIdentity`. Every action invalidates the `["admin"]` prefix like WP-33's.
- **`RequestsPage.tsx`:** the inbox table (project and institution, requester and email, support, received, status), filter text, "Show" select (Open by default, each status, All). Exports `RequestStatusBadge` and `supportMessages`.
- **`RequestPage.tsx`:** every field of the request, the last handler (`actorQuery`) and time, the last message emailed, a link to the created project; for open requests Approve (dialog: slug suggested by `slugify` from the title and validated, title, optional public summary, quotas in GiB / members / processors with the server's defaults), Ask for details (message required) and Decline (alert dialog, optional message).
- **`UsersPage.tsx`:** search by email (debounced 300 ms), status filter, table (email with a Superadmin badge, status, last sign-in, keys "Set (identity N)" / "Not set", passkeys, projects), "Load more".
- **`UserPage.tsx`:** facts (created, last sign-in, keys, keys last changed), Suspend (alert dialog) or Reinstate, Reset identity (alert dialog listing what happens, including the re-share: "Their membership of N projects then waits for the key: an admin of it compares safety codes with them and re-shares the project key"; disabled when the account has no keys), tabs Projects (role, membership state, project status, links to the console project), Passkeys, Sign-in history. A superadmin's own account shows a note instead of the actions.
- **Shared:** `ProjectActions.tsx` now exports `ActionDialog` (with an optional `className`, used for a scrolling height limit), `Footer` and `Failure`. `AdminLayout` nav: Projects, Requests, Users, Instance health, Audit log. `errors.ts` maps `verification-invalid`, `slug-taken`, `admin-is-superadmin`, `requester-suspended`, `request-closed` and `own-account`.
- **Tests:** `src/admin/admin.test.tsx` (request filters, slug suggestions against the server's pattern, modality merging). E2E `e2e/requests.spec.ts`: the form from the sign-in link → code from Mailpit → "Request sent" → the superadmin filters the inbox and approves (slug and title prefilled) → the requester's invitation email arrives → they sign in, set up keys and open the wizard; ask for details and decline (both emails read from Mailpit, the request leaves the Open view); users (search, detail, suspension ends the account's API session, reinstate, reset identity with the re-share text, the membership then waits for the key, own account without actions); axe in both themes on the form (empty and filled), the code step, the confirmation, the inbox, the request page, the approve, ask and decline dialogs, the users table, the user page's three tabs, and the suspend and reset dialogs. `signInAsSuperadmin` moved from `console.spec.ts` to `e2e/helpers.ts`, beside a new `readMail(email, subject, after)`; `e2e/env.ts` sets `YGG_PROJECT_REQUESTS_PER_IP`.

**Verification:** `make check` green (pytest 789 passed, 1 skipped; Vitest web 161 and the other suites; the message catalog check). `CI=1 playwright test e2e/requests.spec.ts --retries 0`: 4 passed (seed included), and with `e2e/console.spec.ts` after moving `signInAsSuperadmin`: console 6 passed. The full suite (`CI=1 playwright test --retries 0`, load average about 10): 40 passed, 4 failed by the 30 s timeout (`members.spec` ×3, `projects.spec` seeded member), the specs WP-33 already reported as slow under load; rerun on their own (`members.spec`, `projects.spec`): 13 passed. Screenshots of the form (both themes, 1280 px and 390 px), the inbox, the user page (desktop and phone) and the reset dialog were checked.

**CI:** the first PR run was cancelled by the E2E job's 20-minute `timeout-minutes` with 51 of 52 tests passed (the WP-33 run had taken 19 min 57 s). The job's budget is now 35 minutes (`.github/workflows/ci-e2e.yml`).

**Deviations and decisions**

- **Verification comes last:** the requester fills the form, then verifies the address, and the token is spent at once. Verifying first would leave a one-hour token waiting while a long summary is written.
- **No terms-of-use link yet:** the terms do not exist (spec §18 open item); the form states the responsibility rule of spec §16 in its own words, with "the operator of this instance" instead of AImageLab, since self-hosted instances show the same form.
- **Fixed modality values:** the checkbox values stay English so superadmins read the same words whatever language the requester used; WP-32b allows free text, so nothing on the server changed.
- **Users are searched by the server** (substring, pages of 100) rather than loaded whole like projects: accounts outnumber projects.
- **Own account:** the console hides suspension and reset for the signed-in superadmin (the server refuses the status change with `own-account`; `ygg-admin reset-identity` stays available).

**Follow-ups**

- **WP-35:** link the landing page's "Request a hosted project" to `/request`; a terms-of-use link on the form once the terms exist.
- **WP-36:** an instance setting to hide the form on installations that take no requests (on-prem superadmins create projects directly, spec §11 step 1).
- **Later (from WP-32b, unchanged):** retention of handled requests; an email to superadmins on new requests (the inbox has no unread count yet); revoking a user's sessions or passkeys without suspending them.

**Gotchas**

- The console pages link back to their section ("← Requests", "← Users"), so in Playwright scope nav links to `getByRole("navigation", { name: "Console sections" })`.
- `readOtp` takes the first six-digit number of the newest email: give E2E request titles no digits (the invitation email repeats the title), and wait for the invitation before signing the requester in.
