import { defineConfig, devices } from "@playwright/test";
import { API_PORT, apiEnv, WEB_PORT, WEB_URL } from "./e2e/env.ts";

const root = new URL("../..", import.meta.url).pathname;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // Twice Playwright's defaults: on a loaded machine (CI runners, or many local workers each
  // running WebGL in SwiftShader and WebAssembly crypto) several specs came close to them.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: WEB_URL,
    trace: "retain-on-failure",
  },
  projects: [
    // `make seed` on the E2E database: the demo project `seed-demo` and its accounts.
    { name: "seed", testMatch: /seed\.setup\.ts$/ },
    {
      name: "chromium",
      dependencies: ["seed"],
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: { args: ["--enable-unsafe-swiftshader"] },
      },
    },
  ],
  // Started in order: the API migrates the database the worker needs.
  webServer: [
    {
      name: "api",
      command: `apps/web/e2e/api.sh ${API_PORT} ${WEB_URL}`,
      cwd: root,
      env: apiEnv,
      url: `http://127.0.0.1:${API_PORT}/v1/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      name: "worker",
      command: "uv run ygg-worker",
      cwd: root,
      env: { ...apiEnv, YGG_LOG_LEVEL: "INFO" },
      wait: { stderr: /Worker starting/ },
      reuseExistingServer: !process.env.CI,
    },
    {
      name: "web",
      command: "pnpm exec vite",
      env: {
        YGG_WEB_PORT: String(WEB_PORT),
        YGG_API_URL: `http://127.0.0.1:${API_PORT}`,
        // Modality plugins ingest stub files (src/upload/stub/) for the upload tests.
        VITE_YGG_STUB_INGEST: "1",
      },
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: !process.env.CI,
    },
  ],
});
