/**
 * The describe benchmark's command (`src/wizard/bench/run.ts`, architecture §40). It loads the
 * benchmark through Vite, as the app's modules need (the registry, the starter templates), and
 * runs it with the arguments given. It calls a paid provider: never in CI.
 *
 *   node scripts/describe-bench.ts --key-file <path> [--budget-usd 2] [--out results.json]
 *     [model[=case,…] …]
 */
import { fileURLToPath } from "node:url";
import { createServer, createServerModuleRunner } from "vite";

const web = fileURLToPath(new URL("..", import.meta.url));
const root = fileURLToPath(new URL("../../..", import.meta.url));
const server = await createServer({
  root: web,
  appType: "custom",
  logLevel: "warn",
  server: { middlewareMode: true, hmr: false, ws: false },
});
const runner = createServerModuleRunner(server.environments.ssr, { hmr: false });
try {
  const bench = (await runner.import(
    "/src/wizard/bench/run.ts",
  )) as typeof import("../src/wizard/bench/run.ts");
  const results = await bench.main(process.argv.slice(2), root);
  // Stopped by the provider (a refused key or model): fail. The budget's stop is the plan.
  if (results.stopped && results.stopped !== "budget") process.exitCode = 2;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await runner.close();
  await server.close();
}
