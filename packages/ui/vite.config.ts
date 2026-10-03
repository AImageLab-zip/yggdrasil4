import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// `vite` serves the component gallery (gallery/); `vitest` runs the tests.
export default defineConfig({
  root: "gallery",
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
  },
  test: {
    root: ".",
    environment: "jsdom",
    setupFiles: ["tests/setup.ts"],
  },
});
