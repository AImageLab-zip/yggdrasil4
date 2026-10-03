# WP-33b · Request form, requests inbox and users UI

- **Status:** todo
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

_To be written by the session that executes this WP._
