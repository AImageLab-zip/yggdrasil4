/**
 * Builds the plugin into one ES module, `dist/plugin.js`, holding no React: JSX compiles to the
 * host's runtime (the `@jsxImportSource @yggdrasil/plugin-api` pragma of each source file) and
 * components take React, the design system and React Intl from `host()`. The same module is the
 * photo set's ingest worker (`src/index.tsx`). Then `scripts/package.ts` writes the package
 * manifest with the module's integrity.
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  build: {
    lib: { entry: "src/index.tsx", formats: ["es"], fileName: () => "plugin.js" },
    target: "es2022",
    emptyOutDir: true,
  },
  test: {
    environment: "jsdom",
    setupFiles: ["tests/setup.ts"],
  },
});
