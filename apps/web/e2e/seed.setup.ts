import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { test as setup } from "@playwright/test";
import { apiEnv, SEED_DIR } from "./env.ts";

const root = new URL("../../..", import.meta.url).pathname;

setup("seed the E2E database", () => {
  setup.setTimeout(240_000);
  mkdirSync(SEED_DIR, { recursive: true });
  // Idempotent: a second run only checks what exists.
  execFileSync("node", ["scripts/seed.ts"], {
    cwd: root,
    env: { ...process.env, ...apiEnv, YGG_SEED_DIR: SEED_DIR },
    stdio: "inherit",
  });
});
