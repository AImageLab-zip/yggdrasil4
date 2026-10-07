# WP-51 · Autosave I: labelmaps, Lock, sign-out and session expiry

- **Status:** done-with-followups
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

**What exists**

- **Labelmap device drafts** (YGG1 §10.5, additive; changelog "Unreleased" in `specs/README.md`; small-object type `labelmap-draft` in the §4 table). Worker: `crypto/labelmapDrafts.ts` (IndexedDB `ygg-labelmap-drafts`, one entry per `[userId, projectId, annotationId]` with `assetId` and `epoch`; sealed under `KDF(S_e, assetId)`; `remove(annotationId, assetId?)` deletes only while the entry is still that asset's, in one transaction) and `service.ts` `saveLabelmapDraft`, `loadLabelmapDrafts` (plaintext buffers transferred), `deleteLabelmapDraft`. Plaintext format: `annotate/labelmapDraft.ts` (`u32be(n) ‖ JSON header ‖ gzipped NIfTI`; header: task, target, `bases` = the server masks the strokes were painted on, `savedAt`, `derivedFrom`).
- **`LabelmapStore`** (`annotate/labelmaps.ts`) rewritten around it: `LabelmapIo` gains `saveDraft`, `loadDrafts`, `deleteDraft`, and `write(seriesId, assetId, plaintext)` takes the asset ID (`sealAssetSource(…, id)` takes an optional ID; after `stale-epoch` the retry draws a new one). Each copy has a `pending` asset ID: the draft (300 ms after a stroke, coalesced) is sealed for it, and the upload (1.5 s) takes it, after which later strokes get a new one. `ready` settles once drafts are read (no empty copy before). `workingFor` restores a matching draft (task + target): the slot already naming the draft's asset deletes it; otherwise the mask is the dirty working copy, uploaded under a **new** asset ID; a draft whose `bases` do not include the slot's current mask, or a non-editable slot, calls `session.conflict(key)`. The draft is deleted once the session's slot holds a server revision naming the copy's saved mask. `keepLocal()` writes every pending draft and waits; `unkept()` drives `beforeunload`; `discard(key)` (Use the saved one) drops the copy and its draft; `clear()` now also closes the store. The store follows the session (`followSession`): `no-slot` / `not-editable` saves resume when the slot is there and editable; a slot that went into conflict during an upload keeps the newer mask dirty (finding 10); other failures retry with back-off 5 s → 60 s (finding 11 and "retried and shown").
- **`AnnotationSession`** (`annotate/session.ts`): `device: DeviceDrafts` (`annotate/deviceDrafts.ts`; also reported to by the store) set when a device write fails, cleared by the next good one; a failed device write schedules the server save. Every non-conflict server failure retries with back-off (was: only `offline`). New `keepLocal()` (await every pending device draft), `unkept()`, `conflict(key)`, `close()` (no timers or writes after a lock), `flush({ keepalive })`; device writes per slot are serialized. `Backend.create/revise` and `WriteInput` take `keepalive`.
- **Keys** (`crypto/keys.ts`): `beforeLock(listener)`; every lock (Lock, sign-out, `sessionEvents` "ended", a broadcast from another tab) awaits the listeners for at most `BEFORE_LOCK_MS` = 5 s while the worker is still unlocked, then runs `onLock` listeners and locks the worker; locks in a tab are serialized. `App.tsx` clears the queries after an ended session's lock, not before.
- **Lifecycle** (`annotate/lifecycle.ts`, `useAutosaveLifecycle(session, store)` in `pages/Workspace.tsx`): `pagehide` and `visibilitychange` → hidden write device drafts at once (hidden also sends the server save with `keepalive`); `beforeunload` prevents leaving while `session.unkept() || store.unkept()`; `beforeLock` runs both `keepLocal`s (and, if the device store failed, both server flushes); `onLock` closes the session and clears the store. The workspace's own `pagehide` listener and the labelmap hook's `onLock(clear)` moved there.
- **UI:** `DeviceDraftsNotice` in the task panel (`data-guide="device-drafts-off"`): "This browser is not keeping drafts; changes are saved to the server only." The labelmap field says "Mask kept on this device, not saved yet." while its strokes are in a draft only, does not call a save waiting for its slot a failure, and "Use the saved one" discards the strokes.
- **Pointer cancel** (`packages/cornerstone/src/LabelmapOverlay.tsx`): `pointercancel` (button −1) ends the stroke like `pointerup`: the diff is recorded (dirty, undo). `VolumeViewer`'s `half()` no longer throws on a volume dropped from the cache during a lock (a console error seen before this WP too).
- **E2E helpers:** `e2e/phantom.ts` (upload the orientation phantom, open the series, crosshair to z = 0, sample the mask; `labelmap.spec.ts` now uses it), `FreshProject.annotationsOf(query)`.

**Tests written first, and what they did on the unfixed code** (`main` at `9cc481e`, run one by one with `--workers=1`):

- `autosave-labelmap.spec.ts`: **all seven failed** at "the stroke shows again": (a) close without `beforeunload`, (b) `Page.crash`, (c) offline + reload, (d) Lock, (e) sign-out, (f) session revoked (`sign-out-others` from another session), (g) Lock from a second tab. Now 7 passed.
- `autosave-answers.spec.ts`: (d) Lock, (e) sign-out, (g) second-tab Lock **failed** (the field came back empty); (f) the expired session **passed** already (the 250 ms device draft is written long before the 3 s save meets the 401). Now 4 passed.
- Vitest: `packages/cornerstone/tests/labelmapOverlay.test.tsx` (a `pointercancel` after painting records the stroke) failed on the old overlay (no stroke recorded). `labelmaps.test.ts`: restore from a draft and its deletion, a draft already named by the slot, a draft painted on another mask (conflict, Use the saved one), a conflict during an upload (Keep mine saves the newer mask), a `no-slot` save resumed when the slot appears, a failing draft write (notice, upload still runs). `session.test.ts`: device failure reported and the server save runs, non-network failures retried with back-off, `keepLocal` then `close`. `DeviceDraftsNotice.test.tsx`: a device store failing its put (`QuotaExceededError`) shows the notice (axe-clean). `crypto/data.test.ts`: labelmap drafts under the asset's derived key, replaced per annotation, conditional delete, across a worker reload. `crypto/keys.test.ts`: `beforeLock` runs before `onLock`, a stuck listener is cut at `BEFORE_LOCK_MS`. These use the new APIs, so they were not run on the old code.

**Cost** (512 × 512 × 300 `uint8` mask, a 100-slice structure): NIfTI assembly + gzip ≈ 150–180 ms (Node, vitest) and ≈ 140 ms for the gzip alone in Chromium's `CompressionStream` (78.6 MB → 90 KiB); building the header and sealing < 2 ms. Recorded in `docs/architecture.md` §4.7.

**Verification** (this session)

- `make check`: green (pytest 1078 passed, 6 skipped; web 348; cornerstone 53; the other suites).
- `pnpm exec playwright test autosave-answers autosave-labelmap`: 11 passed (4 + 7).
- `make e2e` (accumulated `ygg_e2e`): 75 passed, 2 skipped (opt-in), 2 did not run, 1 failed: `projects.spec.ts` "Ada annotates from her queue…" expected the "Recovered unsaved changes" note after a closed tab, but the closing tab's `keepalive` save (sent on `visibilitychange`, past the page's routes) had already reached the server, so there was nothing to recover. The spec now accepts either (the value is back and saved in both); `projects.spec.ts` then passed in full (11 passed). Among the passes: `labelmap.spec.ts`, `golden-path.spec.ts`, every `a11y-routes.spec.ts` test, `upload.spec.ts` (its Lock test), `keys.spec.ts`.

**Deviations and decisions**

- The draft's asset ID is the one its upload takes (the WP's "under the mask asset's object key"); a restored draft is re-uploaded under a new ID rather than reusing one that may be half uploaded. An asset uploaded but never named by a revision (a lock mid-upload) stays an orphan derived asset, as before.
- A restored draft whose base differs from the slot's mask is not applied silently: the slot goes into the session's existing conflict UI ("Keep mine" / "Use the saved one").
- Non-network server failures of answers are retried with back-off too (the WP said so for labelmaps and "the server save is retried" for a failed device write); the error stays shown.
- `keepalive` is used on `visibilitychange` → hidden only (a page that is hidden first and then closed); on `pagehide` the async sealing seldom finishes, so it only writes device drafts, best effort.
- The `beforeLock` wait is bounded at 5 s; after that the keys lock anyway.

**Follow-ups**

- Orphan derived assets (an upload that completed while its tab locked or closed before a revision named it) are not purged; WP-40's lifecycle may want to collect derived assets no revision references.
- Labelmap drafts of tasks or series that are never opened again stay on the device (there is no list of them in the UI); answers' drafts behave the same.
- The upload writes the NIfTI again rather than reusing the draft's bytes (≈ 150 ms on a large mask).
- WP-52 (shapes in progress, numbers, reviews, background sync) can reuse `beforeLock`, `DeviceDrafts` and `useAutosaveLifecycle`.

**Gotchas**

- `beforeLock` listeners may use the worker (they run before it locks); `onLock` listeners still must not.
- `LabelmapStore` waits for `loadDrafts` (which waits for the project keys) before it makes an empty copy: tests `await store.ready`.
- Playwright: a `beforeunload` guard makes `page.reload()` wait for the dialog while a stroke or answer is in no draft; specs that reload right after typing or painting must let the draft (≤ 1 s) happen first.
