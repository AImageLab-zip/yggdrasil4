# WP-52 · Autosave II: shapes, numbers, reviews, background sync; no Save buttons

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (2. Autosave and known bugs)
- **Depends on:** WP-51
- **Spec:** §6, §11 (wizard basics), §12; `docs/architecture.md` §10

## Goal

Finish the autosave invariant: shapes in progress, typed numbers and review reasons are kept like answers; drafts reach the server without reopening their item; and the app has no Save buttons left.

## Inputs from earlier WPs

- **WP-51:** device drafts for labelmaps, the `beforeLock` flush, page-lifecycle flushes, visible draft failures, and the autosave E2E matrix (`autosave-labelmap.spec.ts`, `autosave-answers.spec.ts`).
- Loss points this WP closes (numbers from the Phase 1b survey):
  - **6.** **Non-network, non-conflict errors are never retried** (4xx validation, 403, `unknown-task` after a manifest edit, seal errors); the value stays dirty until the next edit, and a draft whose task left the screen is never recovered or deleted (`apps/web/src/annotate/session.ts:541-544`).
  - **7.** **No background draft sync:** drafts from offline work or closed tabs reach the server only when that item is reopened; drafts that fail to open are skipped silently (`annotate/TaskPanel.tsx:177-188, 345-348`; `session.ts:275-302`).
  - **8.** **Shapes in progress live only in React state** (`packages/cornerstone/src/ShapeOverlay.tsx:261`): an unfinished polygon is lost on tab close, reload, series or item change, Escape, or any tool or label change (`:425`), including arming the brush, review mode or the task leaving the screen; a two-click box between its clicks likewise (`:345-351, 396`); a move or resize commits only on `pointerup` (`:453-458`).
  - **12.** **Number fields:** React Aria `NumberField` calls `onChange` only on commit (blur, Enter, stepper), so typed digits are lost on tab close, reload, item change or Lock (`plugins/annotation-values/src/inputs.tsx:63-77`).
  - **13.** **Review verdict and reason** (also for processor proposals): the reason lives only in `useState`, with no device draft, retry or offline queue; it is lost on Cancel, tab close or navigation (`annotate/ReviewSection.tsx:105-167`, `annotate/Proposals.tsx:127-150`, `annotate/TaskPanel.tsx:620-630`).
  - **14.** *(optional)* Brush mode, size, threshold range and the armed tool reset on reload (`annotate/labelmaps.ts:521-525`): preferences, not data.
- **Save buttons that hold local unsaved text** (decision 2 of Phase 1b):
  - `apps/web/src/wizard/BasicsStep.tsx:136` (title and summary) and `:236` (encrypted protocol and notes; unsaved text sits in `useState`);
  - `apps/web/src/pages/Members.tsx:441` (`RoleDialog`) and `:478` (`AccessDialog`: flags and site).
- Controls that stay, because they are not saves: the annotation **Submit** (spec §6 status change), conflict choices, review Accept/Reject (a status change), Publish, Send invitation, Upload, Register, Run, Approve, Confirm key and the like.

## Scope

- **Errors (6):** retry non-network errors with back-off where a retry can succeed; for the rest (a task that left the manifest, validation), keep the draft, show it on the item with its reason and let the user copy or discard it; drafts are never deleted unseen.
- **Background sync (7):** after unlocking, and when the browser comes back online, a sync pushes every device draft of the project to the server (oldest first), opening drafts in the worker; drafts that fail to open are listed, not skipped.
- **Shapes in progress (8):** keep the in-progress geometry (polygon vertices, the first corner of a two-click box, a move or resize in progress) in the annotation's device draft as an in-progress shape, restore it on reopen, and commit moves and resizes on `pointercancel` and page hide. Tool and label changes keep the unfinished shape rather than dropping it.
- **Numbers (12):** track the typed value (the input's text) as the draft, committing the parsed number when valid.
- **Reviews (13):** the verdict reason has a device draft per annotation, survives Cancel and reload, and a failed or offline verdict is queued and retried.
- **Preferences (14, optional):** remember brush mode, size, threshold and the armed tool per device (not patient data; `localStorage` is fine).
- **Save buttons:** title and summary, protocol and notes autosave (debounced, the encrypted ones through the draft store first, with a "Saved" status line); the member role and access controls apply on change, inline, with an undo toast. A change that signs a log record (a promotion to or demotion from admin) may keep an in-place confirmation, like Submit, because it is a signed status change rather than a save; state this in arch §10.
- **Guard:** a test fails if any message in `apps/web/src/i18n/en.json` (or a plugin catalog) has the default text "Save", or if a button's accessible name is "Save" on any route of the a11y sweep.

## Out of scope

Labelmaps and the Lock path (WP-51). Region-level tasks (WP-55).

## Acceptance

Write the E2E tests first, run them on the unfixed code and record which fail in the handoff notes.

- Extend the WP-51 matrix (tab close, crash, offline and reload, Lock, sign-out, session expiry, lock from another tab) to: an unfinished polygon, a two-click box after its first click, a number typed without blur, a review reason typed in the dialog, the wizard's protocol text and summary. All survive and reach the server.
- E2E: drafts written offline in two items reach the server after reconnecting without opening either item.
- E2E: a draft whose task was removed by a manifest edit is shown with its reason and can be discarded.
- Members E2E: changing a member's flags or site applies immediately and survives reload; the role change follows the recorded rule.
- The "no Save" guard passes, and fails if a `Save` button is reintroduced (show it once in the PR).
- `make check` and `make e2e` are green; `pnpm --filter @yggdrasil/web messages` leaves no stale IDs.

## Handoff notes

*Written by the session that executes this WP.*
