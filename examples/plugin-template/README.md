# Template plugin: `org.example.rating`

A catalog plugin for Yggdrasil 4 (WP-103): the annotation type `org.example.rating@1`, a rating from one star to a task's maximum, at any level. Copy it to start your own; the guide is "Writing a task plugin" on the landing site (`apps/landing/src/content/docs/docs/task-plugin.mdx`).

```bash
pnpm --filter @yggdrasil/plugin-template test    # the control, the editor and the contract
pnpm --filter @yggdrasil/plugin-template build   # dist/plugin.js and dist/yggdrasil-plugin.json
```

`dist/` holds the plugin package: the ES module and its manifest (`src/manifest.json` with the module's integrity, written by `scripts/package.ts`). A superadmin adds both files in the console's **Plugins** section and enables the plugin; the E2E test `apps/web/e2e/plugins.spec.ts` does exactly that.

| File | What it is |
| --- | --- |
| `src/index.tsx` | The plugin: body and config checks, the reader's control, the wizard's editor, the type. |
| `src/manifest.json` | The package manifest without its integrity. |
| `scripts/package.ts` | Adds the built module's integrity and writes `dist/yggdrasil-plugin.json`. |
| `vite.config.ts` | Builds one ES module with no imports. |
| `tests/plugin.test.tsx` | Renders the control and the editor with a host built from the real libraries. |
