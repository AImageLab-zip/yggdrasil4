import { defineConfig, devices } from "@playwright/test";

/**
 * The production smoke suite (`e2e-prod/`), run by `deploy/smoke.sh` against the stack of
 * `deploy/compose.yml`: no web servers of its own. The stack's names are under .localhost and
 * its certificates come from Caddy's local CA, which Node trusts through NODE_EXTRA_CA_CERTS and
 * the browser is told to accept.
 */
const appUrl = process.env.YGG_E2E_WEB_URL;
if (!appUrl) throw new Error("run the production suite through deploy/smoke.sh");

export default defineConfig({
  testDir: "e2e-prod",
  // Match the development suite's concurrency cap on shared hosts.
  workers: 4,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  timeout: 60_000,
  use: {
    baseURL: appUrl,
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: {
          args: [
            "--enable-unsafe-swiftshader",
            // *.localhost resolves to ::1 first; the stack listens on 127.0.0.1.
            "--host-resolver-rules=MAP *.ygg.localhost 127.0.0.1, MAP ygg-data.localhost 127.0.0.1",
          ],
        },
      },
    },
  ],
});
