import { execFileSync } from "node:child_process";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/** The commit this build is made from, for the About dialog's source link (AGPL §13). */
function commit(): string {
  if (process.env.YGG_COMMIT) return process.env.YGG_COMMIT;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

// YGG_WEB_PORT and YGG_API_URL let the E2E suite run its own servers beside the dev ones.
const port = Number(process.env.YGG_WEB_PORT ?? 5173);
const apiUrl = process.env.YGG_API_URL ?? "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __YGG_BUILD__: JSON.stringify({
      version: process.env.YGG_VERSION ?? "0.0.0-dev",
      commit: commit(),
      // A modified deployment must link its own source: set YGG_SOURCE_URL when building it.
      sourceUrl: process.env.YGG_SOURCE_URL ?? "https://github.com/lorenzobrg/yggdrasil4",
    }),
  },
  // Cornerstone3D (docs/spikes/cs3d-loaders.md): the DICOM image loader starts its decode worker
  // from `new URL(..., import.meta.url)`, which pre-bundling would break; its CommonJS
  // dependencies still need pre-bundling. The workers are ES modules.
  optimizeDeps: {
    exclude: ["@cornerstonejs/dicom-image-loader"],
    include: [
      "@cornerstonejs/core",
      "@cornerstonejs/metadata",
      "dicom-parser",
      // Imported only by the spike's NIfTI worker: found late, it would reload the page in dev.
      "nifti-reader-js",
      ...[
        "codec-charls/decodewasmjs",
        "codec-libjpeg-turbo-8bit/decodewasmjs",
        "codec-libjxl/decodewasmjs",
        "codec-openjpeg/decodewasmjs",
        "codec-openjph/wasmjs",
      ].map((codec) => `@cornerstonejs/dicom-image-loader > @cornerstonejs/${codec}`),
    ],
  },
  worker: { format: "es" },
  server: {
    host: "127.0.0.1",
    port,
    strictPort: true,
    proxy: {
      "/v1": apiUrl,
    },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
