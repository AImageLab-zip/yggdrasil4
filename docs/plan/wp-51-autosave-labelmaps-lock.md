# WP-51 · Autosave I: labelmaps, Lock, sign-out and session expiry

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (2. Autosave and known bugs)
- **Depends on:** WP-43 (Lock and session changes); after WP-50
- **Spec:** §6 (annotation lifecycle), §12 ("Drafts autosave every few seconds, to encrypted IndexedDB first and then the server, so a closed tab loses nothing"); `specs/ygg1/README.md` §10.4; `docs/architecture.md` §4.7, §10, §11

## Goal

Every labelmap stroke and every answer reaches an encrypted device draft within about a second and the server soon after, and nothing is lost when the tab closes or crashes, the browser goes offline, the user locks or signs out, another tab locks, or the session expires. This is the product invariant in `CLAUDE.md` (decision 2 of Phase 1b).

## Inputs from earlier WPs

The current pipeline (`main` at `a308485`):

- **Answers, shapes and labelmap bodies:** `AnnotationSession` (`apps/web/src/annotate/session.ts`), owned by the workspace page. Device draft 250 ms after a change (IndexedDB `ygg-annotation-drafts`, sealed under the annotation's object key, YGG1 §10.4); server revision at most every 3 s; `offline` errors back off from 5 s to 60 s; 409/404 become a conflict; other errors are shown and not retried; `flushLocal` on `pagehide`, `flush` on unmount and on Next item.
- **Labelmaps:** `LabelmapStore` (`apps/web/src/annotate/labelmaps.ts`) keeps the working copy in memory, uploads 1.5 s after the last stroke as a gzipped NIfTI sealed as a derived asset, then calls `session.change`; it retries every 5 s. No device draft, no `pagehide` flush.
- **Listeners:** the workspace listens to `pagehide` only (`pages/Workspace.tsx:108-111`); no `beforeunload` or `visibilitychange` anywhere in the workspace.

Loss points this WP closes (numbers from the Phase 1b survey):

- **1.** **Labelmap strokes not yet uploaded** are lost on tab close, crash or reload: everything since the last upload, plus the 1.5 s delay and the gzip, seal and upload time. The session's device draft names a new mask 250 ms later still, so a tab closed in between leaves an orphaned asset and loses the strokes. (`labelmaps.ts:298-305, 375-414`.)
- **2.** **Labelmap strokes on Lock, sign-out, session expiry or a lock broadcast from another tab:** `lockHere` (`crypto/keys.ts:161-167`) locks the worker, then `onLock` runs `store.clear()` (`labelmaps.ts:436-444, 528`), dropping dirty copies and uploads in flight; the unmount flush runs only after `KeyGate` has swapped to Unlock.
- **3.** **Session answers on Lock, sign-out or expiry:** the unmount flush runs against a locked worker; `saveLocal` throws and the error is swallowed (`session.ts:448-450`); server writes fail as kind `error`, which is not retried. No lock or sign-out step awaits pending saves (`Workspace.tsx:110-114`, `auth/session.ts:59-67`).
- **4.** **`pagehide` is best effort:** the async seal and IndexedDB put may not finish before the page freezes; no `visibilitychange` handler (mobile tabs are killed without `pagehide`); no `keepalive` server save; no `beforeunload` guard while saves or mask uploads are pending (`Workspace.tsx:108`, `session.ts:630-635`).
- **5.** **A failed device-draft write is silent** (private mode, quota): no device copy until the server save succeeds (`session.ts:448-450`).
- **9.** **Brush stroke in progress:** voxels change live, but `layer.stroke` (marks dirty, pushes undo) runs on `pointerup` only; `pointercancel` goes to the same handler, which returns early when `event.button !== 0` (`packages/cornerstone/src/LabelmapOverlay.tsx:286, 297`), so a cancelled touch or pen stroke is probably never marked dirty.
- **10.** **Mask upload racing a conflict:** if the slot enters conflict during an upload, `session.change` is ignored but `held.saved` takes the new asset and `dirty` becomes false, so "Keep mine" re-saves the older mask (`labelmaps.ts:380-402` vs `session.ts:393-394`).
- **11.** **Labelmap save blocked** (`no-slot`, `not-editable`): `dirty` stays set and the save is never rescheduled (`labelmaps.ts:380-384`).

## Scope

- **Labelmap device drafts:** after each stroke (debounced, within about 1 s), seal the working copy (or its dirty slices) into an encrypted device store under the mask asset's object key, keyed by annotation and asset ID; restore it when the item opens, before or instead of the server copy when newer; delete it once the server holds that version. Specify the local format as an additive YGG1 section (§10.5, labelmap drafts) and `specs/README.md` changelog entry. Measure the cost on a 512² × 300 mask and record it.
- **Lock, sign-out, expiry, broadcast lock:** one `beforeLock` step that every path awaits (with a bounded timeout): flush sessions and labelmap stores to device drafts while the worker is still unlocked, then lock. Server writes that fail with 401 keep their device draft and resume after the user signs in and unlocks again; nothing is dropped by `store.clear()`.
- **Page lifecycle:** flush device drafts on `visibilitychange` to hidden and on `pagehide`; send small pending answer saves with `keepalive`; a `beforeunload` guard while anything is not yet in a device draft.
- **Failures visible:** a failed device-draft write shows a persistent notice ("This browser is not keeping drafts; changes are saved to the server only") and the server save is retried; non-network server errors on labelmaps are retried with back-off and shown.
- **Pointer cancel:** a cancelled stroke commits what it painted (marks dirty, pushes undo).
- **Race and blocked saves:** a conflict during an upload keeps the newer local mask dirty; `no-slot` and `not-editable` saves are rescheduled when the slot or permission changes, or surfaced as a conflict the user resolves.

## Out of scope

Shapes in progress, number fields, review reasons, background sync and the Save buttons (WP-52). Undo history across reloads (optional, not planned).

## Design notes

- Device drafts are the first line; the server is the second. A path that cannot reach a device draft (no IndexedDB) must say so, never fail silently.
- The `beforeLock` flush runs before the worker forgets keys: after `lock`, nothing can be sealed.

## Acceptance

Write the E2E tests first, run them on the unfixed code and record which fail in the handoff notes.

- `apps/web/e2e/autosave-labelmap.spec.ts`: paint strokes, then, without waiting for the upload: (a) close the page with `runBeforeUnload: false`, (b) crash it through CDP `Page.crash`, (c) go offline and reload, (d) Lock, (e) sign out, (f) expire the session (revoke it through the API), (g) lock from a second tab. After reopening (and signing in and unlocking where needed) the strokes are there, and they reach the server once online (checked through the API).
- The same matrix for a typed answer in `autosave-answers.spec.ts` for (d)–(g).
- Vitest: a `pointercancel` after painting marks the layer dirty; a conflict during an upload leaves the newer mask dirty; a `no-slot` save is retried when the slot appears; a failing IndexedDB put shows the notice.
- `labelmap.spec.ts`, `golden-path.spec.ts` and `a11y-routes.spec.ts` stay green; `make check` is green.

## Handoff notes

*Written by the session that executes this WP.*
