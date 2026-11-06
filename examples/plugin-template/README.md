# Template plugin: `org.example.rating`

A catalog plugin for Yggdrasil 4: the annotation type `org.example.rating@1`, a rating from one star to a task's maximum, at any level. Copy it to start your own; the guide is "Writing a task plugin" on the landing site (`apps/landing/src/content/docs/docs/task-plugin.mdx`).

```bash
pnpm --filter @yggdrasil/plugin-template test    # the control, the editor, the catalogs and the contract
pnpm --filter @yggdrasil/plugin-template build   # the package in dist/
```

`dist/` holds the plugin package: the ES module, its English and Italian message catalogs (`messages.en.json`, `messages.it.json`) and its manifest (`src/manifest.json` with the integrity of the module and of each catalog, written by `scripts/package.ts`). A superadmin picks all of them together in the console's **Plugins** section and enables the plugin; the E2E test `apps/web/e2e/plugins.spec.ts` does exactly that.

Texts are React Intl messages whose IDs start with the package's ID (plugin API 1.10.0). The app merges the catalog of its interface's language into its own: the control formats them with `host().intl.useIntl()`, and the app translates the type's name, description and example by `nameId` and `helpIds`. A package may also hold images (PNG, JPEG, WebP, SVG): list them in `files` and show them with `fileUrl(name)`; the dental plugin (`plugins/dental`) does, and uses the other 1.10.0 extensions too (refusal reasons, thumbnails, digit keys on one item).

| File | What it is |
| --- | --- |
| `src/index.tsx` | The plugin: body and config checks, the reader's control, the wizard's editor, the type. |
| `src/messages.ts` | The messages, in English and Italian. |
| `src/manifest.json` | The package manifest without its integrities and files. |
| `scripts/package.ts` | Writes the catalogs, adds the integrities and writes `dist/yggdrasil-plugin.json`. |
| `vite.config.ts` | Builds one ES module with no imports. |
| `tests/plugin.test.tsx` | Renders the control and the editor with a host built from the real libraries. |
