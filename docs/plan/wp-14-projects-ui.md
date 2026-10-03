# WP-14 · Projects UI and project keys

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-08, WP-10, WP-11
- **Spec:** §2, §8 (recovery option D, "Recovery: re-share only" badge), §9 (invitations); `docs/architecture.md` §4.5, §4.7

## Goal

Members see their projects, and their crypto worker holds the project's epoch keys after verifying the signed log. Every later client WP decrypts through what this WP adds. (G1 split the original WP-14: the members page and key re-share are WP-14b.)

## Inputs from earlier WPs

- Routes: put project routes under the pathless `keysRoute` in `apps/web/src/router.tsx`, as lazy chunks; replace `pages/Home.tsx` (WP-07, WP-08).
- Worker: `crypto/service.ts` holds the identity; add key operations behind `requireUnlocked()`. The worker never calls the API: the page fetches and hands over ciphertext (WP-08). `@yggdrasil/crypto` provides `replayLog`, `adminSet`, `verifyEpochRecord`, `openEpochChain`, `epochSecret`, `deriveObjectKey`, `openSmallObject` (WP-03).
- API: `GET /v1/projects`, `GET /v1/projects/{id}`, `GET …/log?after=`, `GET …/wrap` (the caller's newest wrap plus chain entries), `GET …/secrets`, `GET …/audit`, `GET /v1/me/invitations` (WP-09, WP-10, WP-11). `LogState` uses `Map` and `Uint8Array`, which structured clone handles (WP-03).
- The seed project `seed-demo` (`make seed`) has two admins, an annotator scoped to one site, a manifest and a `deid-uid` secret; recovery codes are in `.seed/users.json` (WP-11).

## Scope

- **Project list and overview:**
  - status, the user's role and site, badges (including "Recovery: re-share only"), and an entry point to the wizard (WP-15) for `shell` and `keyed` projects;
  - pending invitations from `GET /v1/me/invitations`, with the "awaiting key" state explained.
- **Log verification in the worker:** replay the project's signed log, pin the root (TOFU) on first contact, and keep the replayed `LogState` per project. A changed root, a fork or a rollback of the pinned head raises an alert and blocks key operations for that project.
- **Trust store:** pinned roots, log heads and seen member keys (needed by WP-14b's auto-wrap policy), kept in IndexedDB encrypted under a key derived from the identity, so it works on untrusted devices too. Never plaintext.
- **Epoch keys in the worker:** open `GET …/wrap` with `openEpochChain`, check every key against the log, and keep them per project. Expose only operations: derive an object key and open or seal small objects for an object ID. No key leaves the worker.
- **Project texts:** decrypt `protocol`, `notes` and project secrets for display.
- **Audit tab:** events from `GET …/audit`, with reasons decrypted client-side.
- Add `Table` to `packages/ui` if the list needs it.

## Out of scope

- The members page, invitations, removals and key re-share (WP-14b).
- The wizard (WP-15, WP-16).

## Acceptance

- Unit tests (worker, `fake-indexeddb`): log replay with root pinning, alerts on a changed root and on a forked or rolled-back log, wraps opened through a chain after a rotation, a key that does not match its epoch record refused.
- Playwright: a seeded member opens the project overview and sees the decrypted secret and protocol; a pending invitee sees the invitation and no project data.
- axe on the new pages, both themes.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
