/**
 * The E2E suite runs its own API, worker and web server on ports beside the dev ones, against
 * its own database (`ygg_e2e`) on the compose Postgres, so it never touches dev data or dev
 * rate-limit windows. Mail goes to the shared Mailpit; every test uses fresh addresses.
 */
export const WEB_PORT = 5180;
export const API_PORT = 8180;
export const WEB_URL = `http://localhost:${WEB_PORT}`;
export const MAILPIT_API = "http://127.0.0.1:8025/api/v1";

/** API settings for every server process and `ygg-admin` call of the suite. */
export const apiEnv: Record<string, string> = {
  YGG_DATABASE_URL: "postgresql://ygg:ygg@127.0.0.1:5432/ygg_e2e",
  YGG_WEB_ORIGINS: JSON.stringify([WEB_URL]),
  YGG_WEBAUTHN_RP_ID: "localhost",
  // Every test signs in from 127.0.0.1; per-IP limits would trip across a run.
  YGG_AUTH_REQUESTS_PER_IP: "100000",
  // The seeded accounts (`seeded.ts`) sign in from many tests.
  YGG_OTP_REQUESTS_PER_EMAIL: "100000",
  // Requests (WP-33b) are submitted from 127.0.0.1 by many tests and runs.
  YGG_PROJECT_REQUESTS_PER_IP: "100000",
  YGG_LOG_LEVEL: "WARNING",
  // Multipart from 6 MiB in parts of 5 MiB (S3's minimum), so uploads test both paths cheaply.
  YGG_UPLOAD_MULTIPART_THRESHOLD_BYTES: String(6 * 2 ** 20),
  YGG_UPLOAD_PART_SIZE_BYTES: String(5 * 2 ** 20),
};

/** Recovery codes of the accounts `make seed` creates in the E2E database (`seed.setup.ts`). */
export const SEED_DIR = new URL("../../../.seed/e2e", import.meta.url).pathname;
