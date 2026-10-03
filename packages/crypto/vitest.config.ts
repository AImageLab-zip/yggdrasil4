import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The streaming test forces garbage collection to measure what the encryptor retains.
    execArgv: ["--expose-gc"],
    testTimeout: 60_000,
  },
});
