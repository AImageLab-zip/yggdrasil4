# WP-98 · Bulk upload command line (`ygg`)

- **Status:** done-with-followups
- **Phase:** 2 (item 3, [later-phases.md](later-phases.md))
- **Depends on:** WP-79
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 3 and the owner's decisions there first)

## Goal

A `ygg` command uploads large datasets with the same de-identification and encryption as the browser.

## Scope

- TypeScript compiled with Deno, reusing `@yggdrasil/deid` and `packages/crypto`; sign-in with a device key; resume; mapping files.

## Out of scope

Export from the CLI (the export worker replaces it).

## Acceptance

- Integration test: upload a folder with the CLI and open it in the web app.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

Built on 14 October 2026 (`docs/architecture.md` §34; user docs `apps/landing/src/content/docs/docs/cli.mdx`, "Bulk upload from the command line").

**What exists**

- `apps/cli` (`@yggdrasil/cli`): `ygg login | logout [--forget] | whoami | projects | upload <folder> --project <slug|id> --mapping <csv> [--site] [--assign <prefix>] [--include-flagged | --skip-flagged] [--dry-run] [--restart] [--batch n]`.
  - `src/api.ts` the typed client on the server's origin (sent as `Origin`), cookies in memory, one refresh and retry on 401; `src/keys.ts` email-code sign-in, device unlock, device approval (YGG1 §11.6) and the signed device-slot change; `src/config.ts` the credentials file (0600), the log pins (`trust.json`); `src/project.ts` log replay against the pins, epoch keys from the wrap, manifest checked against the log, `deid-uid` secret (created create-only for admins), decrypted index; `src/files.ts` lazy `DiskFile`s and the folder walk; `src/ingest.ts` the built-in plugins' pipelines in process; `src/plan.ts` pseudonyms from the mapping file (`--assign`), timepoints, flagged series, plan problems; `src/run.ts` the orchestrator (ported from the web app's); `src/state.ts` kept uploads sealed as `draft-store` objects.
  - `deno.json`: `deno task check`, `deno task compile` (bundle with `deno bundle`, then `deno compile --no-config`) → `dist/ygg` (about 110 MB).
- `packages/upload` (`@yggdrasil/upload`), moved out of `apps/web/src/upload` so the web app and the CLI share them: `mapping` (the CSV format), `transfer` (the upload client behind a `TransferApi`), `retry` (API errors recognised by shape, `isApiFailure`), `container` (`containerReader`), `layout` (`seriesLayout`, `fileGeometry`, `assetIdentity`), `structure` (completion flags). The web app's `upload/client.ts`, `mapping.ts`, `sealing.ts` and `run.ts` re-export what they used to define; `upload/retry.ts` and `upload/structure.ts` are gone (imports point at the package).
- Tests: `apps/cli/tests` (plan, files and ingest routing, credentials, pins and kept uploads, the session's refresh), `packages/upload/tests/transfer.test.ts`; E2E `apps/web/e2e/cli.spec.ts` (login with approval on the Security page, refused plan, dry run, upload stopped after one batch and resumed without duplicates, the decrypted instance, the series in the viewer, logout).
- CI: `web/deno` checks and compiles the binary; `e2e` sets up Deno 2.9.7, compiles it and runs the suite with `YGG_CLI_BINARY`.

**Commands:** `deno run -A apps/cli/src/main.ts …` (from source), `cd apps/cli && deno task compile` (CLAUDE.md).

**Decisions taken without the owner** (recommended options, recorded in architecture §34)

- Sign-in is the browser's: email code, then device approval from a trusted device; the device key's raw bytes live in a 0600 file (the CLI's equivalent of a non-extractable IndexedDB key). No separate API token or CLI-specific auth path, so no new API operations.
- Pseudonyms come only from the mapping file; `--assign <prefix>` gives new ones and writes them into the mapping file before uploading. Flagged series stop the upload until `--include-flagged` or `--skip-flagged`. Clinical forms are left empty (completed in the web app); on-upload processor triggers do not run; pixel masks stay the upload page's.
- Log trust is TOFU per server, account and project (`trust.json`), refusing another root or a rollback/fork; no reset in the CLI (the web app's).
- No format conversion (as for the browser). Thumbnails only where the ingest previews without `ImageDecoder` (uncompressed DICOM).
- `YGG_CLI_INTERRUPT_AFTER_BATCHES` is a testing aid (aborts as Ctrl+C after n batches), used by the E2E spec because a real Ctrl+C races a small upload.

**Follow-ups**

- Release binaries per platform (`deno compile --target …` in `release.yml`), with the release work; until then users build from source.
- Clinical form values from a CSV; on-upload processor triggers (needs the web app's `jobInputs` grant scope in a shared package); pixel masks from a file.
- Upload pipelines run in one process, two series at a time; Deno workers could parallelise de-identification for very large datasets.
- A download helper for multi-part exports, if users need one (later-phases item 3).

**Gotchas**

- `deno compile` with the app's `deno.json` (`nodeModulesDir: "manual"`) embeds all of the workspace's `node_modules` and misses pnpm's nested links (`@hpke/common`); compile the bundle with `--no-config`.
- `deno bundle` downloads esbuild from npm on first use, and is experimental in Deno 2.9.
- The CLI's type check needs the DOM lib (`ImageDecoder`, `OffscreenCanvas` in `@yggdrasil/ingest`'s preview): `deno.json`'s `compilerOptions.lib`.
