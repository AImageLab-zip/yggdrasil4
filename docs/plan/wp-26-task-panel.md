# WP-26 · Task panel and annotation workflow

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-13b, WP-20, WP-25
- **Spec:** §6 (lifecycle), §12 (annotation workflow, number keys); `docs/architecture.md` §4.7

## Goal

Annotators work through a queue with a task panel generated from the manifest, and drafts are never lost.

## Inputs from earlier WPs

- WP-25: the annotation API (revisions, transitions, queue, progress counts). WP-13/13b: `FieldRenderer`, the classification and value plugins, the show-if evaluator and the payload validators. WP-20: the shell's task panel zone, shortcut registry and undo stack.
- WP-14/19: object-key operations in the worker. Annotation payloads are `annotation-payload` small objects bound to the annotation ID and revision.
- Plaintext never goes into unencrypted IndexedDB (`docs/architecture.md` §4.7).

## Scope

- **Task panel:**
  - only the tasks for the current level and modality, in manifest order, with required tasks marked and show-if applied;
  - rendered with `FieldRenderer` and the annotation-type plugins.
- **Autosave** every few seconds: first to IndexedDB encrypted under the annotation's object key, then to the server.
- **Submit**, and a **review mode** to accept or reject with an encrypted reason.
- **Queue:** "Next item" uses the queue endpoint. Progress bars show completion per task.
- **Keyboard:** number keys select classification options.
- **Conflicts:** a revision mismatch is handled with a clear choice for the user.

## Out of scope

Drawing tools (WP-27, WP-28) and processor proposals (WP-31).

## Acceptance

- E2E: annotate a classification and a free-text field on the seed project, reload and see the draft restored, submit, and a reviewer accepts.
- A draft from a tab that was closed is recovered.
- `make check` is green.

## Handoff notes

**What exists**

- **Plugin contract** (`packages/plugin-api`): `AnnotationTypePlugin.numberKeys` (`NumberKeys`: `count(config)`, `pick(config, value, index)`), implemented by the four classification types (`plugins/annotation-classification/src/keys.ts`; the inputs' `NumberKeys` wrapper uses the same functions).
- **Worker** (`apps/web/src/crypto/annotationDrafts.ts`, `service.ts`): `saveAnnotationDraft(projectId, annotationId, text)`, `loadAnnotationDrafts(projectId)` (→ `{annotationId, text}` or `{annotationId, error}`), `deleteAnnotationDraft`. IndexedDB `ygg-annotation-drafts`, entries `[userId, projectId, annotationId]` + `epoch` + an `annotation-draft` small object under the annotation's derived object key. specs/ygg1 §4 (new type) and §10.4 (annotation drafts); specs changelog entry. Test in `crypto/data.test.ts`.
- **`apps/web/src/annotate/`**:
  - `api.ts`: `patientAnnotationsQuery` (every live annotation under a patient, payloads opened in the worker, under `KEYED`), `fetchMine`, `progressQuery`, `nextItem`, and the writes `createAnnotation`, `reviseAnnotation`, `setStatus` (with an optional reason sealed as `audit-reason`), `deleteAnnotation`; writes that seal retry once after `stale-epoch` with the keys re-read.
  - `session.ts`: `AnnotationSession`, the autosave and conflict state machine over a `Backend` (slots keyed `task|target`; device draft after 250 ms, server at most every 3 s, backoff while offline, recovery and conflicts on load, `resolve(key, "mine" | "theirs")`, `submit(keys)`, `flush`, `flushLocal`). The device draft format (`encodeDraft`, `decodeDraft`) is `{v: 1, task, target, base, body, savedAt}`. Unit tests with fake timers in `session.test.ts`.
  - `backend.ts`: `apiBackend(queryClient, projectId, userId)`, mapping API failures to `SaveError` kinds (`conflict`, `offline`, or the problem slug).
  - `tasks.ts`: `sectionsOf(manifest, item)` (patient, study, series and asset sections of the open item), `slotsOf`, `pathOf`, `hasAssetTasks`.
  - `TaskPanel.tsx` (the panel: summary, Annotate/Review switch, Next item, sections, progress, digit shortcuts, undo), `AnnotateSection.tsx` (fields, statuses, rejection reasons, conflict choice, save state, Submit), `ReviewSection.tsx` (non-draft annotations with author, read-only body, review reason, Accept/Reject dialog). Component tests in `AnnotateSection.test.tsx`; `tasks.test.ts`.
- **Workspace** (`pages/Workspace.tsx`, `router.tsx`): the task panel replaces the item summary (kept at the top of the panel); `?asset=` selects the image of a series for asset-level tasks; the session lives in the page (`useAnnotationSession`, flushed on `pagehide` and when leaving).
- **Seed**: `scripts/seed/manifest.json` makes `finding` required and adds `description` (free text, multiline, shown when the finding is `lesion`). `publishManifest` now publishes the file as the next version when a seeded database holds another text, so existing dev and E2E databases pick it up with `make seed`.
- **E2E** (`e2e/projects.spec.ts`, last test; `seeded.ts` gains `BRUNO`, `recoveryCode`, `clearAdaAnnotations`): Ada opens the CT series from her queue, picks "Lesion" with the `2` key, which reveals the description (show-if), types it, sees "All changes saved."; a reload (keys unlocked again) restores both answers as drafts; with POSTs to the annotation routes aborted she edits the text ("Cannot reach the server…"), closes the tab; a new tab recovers the device draft ("Recovered unsaved changes…"), saves it, submits both (statuses "Submitted"), and the queue is then empty. Bruno, in review mode, sees both annotations by Ada's email and accepts the finding with an encrypted reason, shown back decrypted. axe on the panel, the reviewed panel and the verdict dialog.
- **Guide anchors:** `task-panel`, `task-mode`, `next-item`, `queue-empty`, `tasks-loading`, `no-tasks`, `task-section-<level>`, `task-<task id>`, `task-image`, `annotation-status`, `annotation-conflict`, `keep-mine`, `use-saved`, `draft-recovered`, `save-state`, `submit-tasks`, `submit-error`, `review-section-<level>`, `review-item`, `review-author`, `review-reason`, `review-accept`, `review-reject`, `verdict-dialog`, `verdict-reason`, `verdict-confirm`, `task-progress`, `progress-<task id>`.

**Verification**

- `make check` green (pytest 659; Vitest web 130 with the new `annotate/` and crypto tests, classification 17, every other suite unchanged). `make gen`: no drift.
- `CI=1 pnpm exec playwright test --retries 0` (whole suite, fresh servers): 39/39. The new test with `--repeat-each 3 --workers 1`: 3/3.
- Seed upgrade: on a scratch database (`ygg_seedcheck_wp26`, dropped after), `make seed`'s script with the old manifest published version 1, with the new one version 2, and a third run changed nothing.

**Decisions and deviations**

- **Sections along the path.** The spec shows "only the tasks for the current level"; the panel shows the open item's level and the levels above it (and the image level under a series), each as its own section with its own Submit, so a patient-level grade can be answered while looking at the series. Region-level tasks wait for the drawing tools.
- **Device drafts use the annotation's object key** (as the WP asks), not the draft-store key: an epoch rotation keeps them readable through the chain; a removed member keeps what they could read anyway.
- **Every server save is a revision.** Autosave is throttled to one write per 3 s per field; editing a submitted answer turns it back into a draft until submitted again; clearing an answer deletes the annotation (a later answer is a new annotation).
- **Conflicts never overwrite silently.** The reader chooses; an accepted annotation can only be kept as the server has it.
- **The queue's show-if follow-up needs nothing more client-side:** the server leaves show-if tasks out of the queue, so its `tasks` always apply; progress shows show-if tasks as counts without a bar.
- **Review mode lists every non-draft annotation** of the open targets (proposals included); reviewing your own work is allowed, as the server allows it.

**Follow-ups**

- **WP-27/28:** region-level tasks and drawing tools belong in the same panel sections (`sectionsOf` leaves region tasks out). The image of asset-level tasks is chosen in the panel and does not follow the viewer's current image yet; a viewer ↔ panel link (the viewer publishing its current asset, or `?asset=` moving the viewer) is still to do.
- **WP-31:** editing a processor proposal should create the reader's annotation with `derivedFrom` (envelope contract); review mode already lists proposals.
- **WP-34:** the anchors above are stable for tours.
- **Later:** optional Ed25519 signatures of annotations (spec §6); a reader's drafts of hidden (show-if) tasks stay as drafts on the server when the section is submitted.

**Gotchas**

- React mounts effects twice in development: the session must survive a cleanup (`dispose` only stops timers; a later change restarts them).
- The workspace's `located` must stay memoized: the panel reloads its slots whenever the open item's identity changes.
- Number keys reach the active task only when focus is outside text fields and dialogs (the registry's rules); the worklist tree's typeahead swallows digits while it has focus, so tests click a heading first.
- `seeded.ts`'s `clearAdaAnnotations` rejects accepted annotations before deleting them: authors cannot delete accepted work.
