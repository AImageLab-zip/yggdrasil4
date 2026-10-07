# WP-52 · Autosave II: shapes, numbers, reviews, background sync; no Save buttons

- **Status:** done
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

**What exists**

- **Session** (`apps/web/src/annotate/session.ts`): `SaveError.permanent` (set by `backend.ts` `refused()`: a 4xx other than 401, 408, 429 and the conflict problems) makes a slot `stuck`: not retried, kept in its device draft, listed; `discard(key)` gives it up, `retryNow()` sends saves waiting for a retry (the `online` event), `holds(key, id)`. **Shapes in progress:** `Sketch` (task, target, label, geometry `Box | Polygon`, world points), `sketch()`, `dropSketch()`, `restoreSketches()`, `getSketches()`; kept on the device 250 ms later as the device draft of the annotation the shape will become (`encodeSketch`, `{v:1, kind:"sketch", …}`; `decodeEntry` tells answers from sketches; `decodeDraft` refuses sketches). `add()` with the sketch's ID takes it over (same device entry). Device writes are serialized per annotation ID (`local()`), so a late sketch write cannot overwrite the shape's draft. `keepLocal`, `flushLocal`, `unkept`, `close` cover sketches.
- **Shape layer** (`packages/viewer-shell/src/shapes.ts`): `ShapeSketch`, `ShapeLayer.sketches` and `sketch(target, geometry, points | null)`. Host (`annotate/shapes.ts`): one sketch per task; `add` finishing a shape uses the sketch's ID. **Overlay** (`packages/cornerstone/src/ShapeOverlay.tsx`): polygons and a two-click box's first corner live in the layer (local state keeps only a box being dragged and the pointer position); every sketch in the view's plane is drawn (`data-guide="shape-sketch"`, `data-task`, `data-points`); arming its task continues it; Escape and Backspace act on it through the layer; tool and label changes keep it. A move or reshape commits on `pointercancel`, `visibilitychange` → hidden and `pagehide`.
- **Background sync** (`annotate/sync.ts`, `DraftSync`, created in `pages/Workspace.tsx`): on mount (after unlocking), on `online`, and on item changes while masks are listed; answer drafts not held by the session are loaded as slots and saved oldest first (`slotOfDraft` rebuilds the slot from the manifest on screen). Lists `unreadable` (answers, masks; review drafts come from `ReviewDrafts.unreadable`), `task-removed` and `mask` (waits for its series). **`UnsavedDrafts.tsx`** in the task panel (`data-guide="unsaved-drafts"`, entries `unsaved-draft`, `unsaved-draft-reason`) lists these plus stuck slots and off-screen conflicts, with Open, Copy (clipboard), Discard.
- **Reviews** (`annotate/reviews.ts`, `ReviewDrafts`; specs/ygg1 §10.6, small-object type `review-draft`, IndexedDB `ygg-review-drafts`; worker `saveReviewDraft`/`loadReviewDrafts`/`deleteReviewDraft`, `crypto/annotationDrafts.ts` generalized to `textDrafts`). `VerdictDialog` takes the reason from the store (survives Cancel, reload); `confirm` writes the queued verdict to the device, then sends; retryable failures (no answer, 401, 408, 429, 5xx, local errors) stay queued (`data-guide="review-queued"`) with back-off and are sent by the next store after a reload or sign-in; refusals drop the queue, keep the reason (`review-refused`). `OnVerdict` replaced the old `(item, verdict, reason)` callback.
- **Lifecycle** (`apps/web/src/autosave.ts`, `useAutosave(keepers, onOnline)`, `Keeper`): page hide, `beforeunload`, `beforeLock`/`onLock`, `online`. `annotate/lifecycle.ts` now passes the session, a mask keeper, the review drafts and the sync.
- **Numbers:** `NumberField` (`@yggdrasil/ui`) `onTyping(value | null)` parses the text as typed (`@internationalized/number`, new catalog dependency) and freezes the field's value while focused (updated on commits), so typing is not reformatted; `NumberInput` (annotation-values) autosaves the bounded value.
- **Wizard Basics** (`wizard/basics.ts`, `BasicsAutosave`; `BasicsStep.tsx`): title, summary, protocol, notes autosave: draft store (`basicsDraftId(projectId)`, a v7 ID derived from the project's) after 250 ms, server after 1 s, `data-guide="autosave-state"` status line per section ("All changes saved."); restored drafts only on the base the server still holds; empty title not saved (`title-required`).
- **Members** (`pages/Members.tsx`): flags and site apply on change with one Undo toast at a time (`ToastContent.action`, new in `@yggdrasil/ui`); role changes among non-admin roles apply on pick with Undo; promotion to / demotion from admin confirms in place (`data-guide="role-confirm"`, "Make admin" / "Remove admin role"). Dialog buttons are "Done".
- **Brush preference:** `storedBrush()` / `ygg-brush` in localStorage (mode, size, threshold range); the armed tool is not remembered.
- **Guard:** `scripts/messages.ts check` (part of `pnpm --filter @yggdrasil/web test`) fails on a message whose text is "Save" (it printed `members.save` and `wizard.basics.save` on the old code); `a11y-routes.spec.ts` `visit()` fails on a button named "Save".

**Tests written first, and what they did on the unfixed code** (`main` at `6a47b76` plus the specs, `--workers=4`):

- `autosave-shapes.spec.ts` (7 scenarios a–g): **all failed**. (a), (b), (c), (g): the typed number was not back; (d), (e): the number was back (the account menu click blurred the field, committing it) but no shape in progress was on screen; (f): the session never ended (nothing reached the server). Now 7 passed.
- `autosave-reviews.spec.ts` (7 + offline queue): **all 8 failed** (the reason field came back empty; (f) timed out; the offline verdict kept the dialog open with an error). Now 8 passed.
- `autosave-wizard.spec.ts` (7): **all failed** (summary empty after coming back; (f) never noticed the ended session). Now 7 passed.
- `autosave-sync.spec.ts`: both **failed** (the two drafts did not reach the server without opening their items; no list of drafts not saved). Now 2 passed.
- `members.spec.ts` new test: **failed** (no inline application); the other members tests and `wizard.spec.ts` were updated for "Done" and the autosaved protocol.
- The (f) scenario now ends the session right after the change (the old run signed the others out first). The sync spec's first version went offline before opening the second item, which cannot load its annotation list offline (an existing limit, not this WP's); it now refuses annotation writes at the context's network layer instead.

**Verification** (this session)

- `make check` parts: `pnpm lint`, `check-workflows`, `pnpm typecheck`, `pnpm test` (web 369 + messages check, cornerstone 57, ui 47, annotation-values 11, every other suite green), `uv run pytest` (1078 passed, 6 skipped), ruff, mypy: green.
- New unit tests: `session.test.ts` (refusals, `retryNow`, sketches), `reviews.test.ts`, `sync.test.ts`, `wizard/basics.test.ts`, `packages/cornerstone/tests/shapeOverlay.test.tsx` (vertices to the layer, drawn sketches, `pointercancel` and `pagehide` commits), annotation-values typing.
- `make e2e`: **103 passed, 2 skipped** (opt-in), after two fixes found by full runs: the members test's Undo raced the table refresh (the Undo toast is now added before the table refreshes), and `autosave-labelmap.spec.ts` (c) went offline before the saved mask was read under load (the labelmap field now says `data-mask="ready|error|loading"`, and the spec waits for `ready`).
- The guard: on the old code `node scripts/messages.ts check` printed `a Save button (work autosaves; CLAUDE.md): members.save` and `…: wizard.basics.save` and exited 1.

**Deviations and decisions**

- **Masks are not uploaded by the background sync**: an upload needs the series' geometry from its viewer, so labelmap drafts of other series are listed ("open the series to save them") with Open and Discard; the labelmap store uploads them when the series opens (WP-51).
- **Numbers:** the draft is the typed text's number (bounded as the field would commit it), not the raw text: text that is not a number yet ("-", "1.") is not kept.
- **A shape in progress reaches the server when it is finished**, not before (an unfinished polygon is no valid selector); what survives is the shape in progress itself.
- **Review drafts** got their own store and small-object type (`review-draft`, §10.6, additive; changelog "Unreleased") rather than sharing `annotation-draft`: a reviewer may review an annotation of their own and keep a draft of it too.
- **Basics drafts** live in the draft store under an ID derived from the project's (XOR of its last, random byte), since the store keys entries by a v7 object ID and the project's own ID holds the manifest draft. A kept draft whose base the server moved past is dropped (two admins editing the same field).
- **Copy** puts a draft's text on the clipboard: a deliberate export by the reader of their own text, like the mapping file (arch §4.7 lists Blob, File, object URL, Cache, localStorage and unencrypted IndexedDB, not the clipboard).

**Follow-ups**

- Offline, an item not opened before cannot be answered: its patient's annotation list fails to load and the task panel shows the error instead of the fields.
- A saved mask whose download fails (offline) is reported as "cannot be read (format)" and not retried: the asset loader's network failure should be told apart from a bad file.
- Orphan derived assets (WP-51) remain; a mask draft whose task left the manifest can only be discarded (no copy).
- E2E gotcha: pytest reconfigures the shared Garage bucket's CORS; running it next to Playwright made a volume fail to load ("No 'Access-Control-Allow-Origin'"). Run them one after the other.

**Gotchas**

- `useAutosave(keepers)` uses the keepers as effect dependencies: pass a fixed list of stable objects.
- In E2E, a page closed while offline (or with its writes blocked by a route) may still get its `visibilitychange` `keepalive` save to the server once the context is back online; specs that need a draft the server never saw crash the page instead (`autosave-sync.spec.ts`).
- In E2E, typing into a number field that already holds a value must select it first (`selectText()`), or the digits append.
- `ToastQueue.add` returns the key: close an older Undo toast before adding a new one, or Undo may act on an older change.
