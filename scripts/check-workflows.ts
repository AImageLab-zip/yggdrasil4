/**
 * Supply-chain rules for `.github/workflows/*.yml` (review finding L16, WP-45), checked by
 * `make lint` and the `security` workflow next to actionlint:
 *
 * - every workflow has top-level `permissions` that grant nothing beyond reading; a job that
 *   needs more says so itself;
 * - every action is pinned by a full commit SHA, with the release it is in a comment
 *   (`uses: actions/checkout@<40 hex> # v7.0.1`); local actions and reusable workflows
 *   (`./…`) and `docker://` images pinned by digest pass too;
 * - a container image a step names in a registry (`ghcr.io/…:tag`) carries its digest.
 *
 *   node scripts/check-workflows.ts [dir]     # default .github/workflows; exit 1 on a problem
 *
 * The workflows are read line by line, as GitHub's own YAML style writes them (block mappings,
 * one key per line), so the script needs no dependencies and runs before `pnpm install`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SHA_PIN = /^[\w.-]+\/[\w.-]+(\/[^@\s]*)?@[0-9a-f]{40}$/;
const DOCKER_PIN = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;
const VERSION_COMMENT = /^#\s*v?\d+(\.\d+)*\S*$/;
const REGISTRY_IMAGE =
  /\b(?:ghcr\.io|docker\.io|quay\.io|registry\.gitlab\.com)\/[\w./-]+:[\w][\w.-]*/g;

/** The problems of one workflow file, each prefixed with `name:line`. */
export function checkWorkflow(name: string, text: string): string[] {
  const problems: string[] = [];
  const lines = text.split("\n");
  const at = (index: number) => `${name}:${index + 1}`;

  const top = lines.findIndex((line) => /^permissions:/.test(line));
  if (top < 0) {
    problems.push(`${name}: no top-level permissions (add \`permissions: contents: read\`)`);
  } else {
    const inline = (lines[top] ?? "").replace(/^permissions:\s*/, "").replace(/\s*#.*$/, "");
    const block = inline ? [inline] : [];
    for (const line of lines.slice(top + 1)) {
      if (!/^\s/.test(line) && line.trim() !== "") break;
      block.push(line.replace(/\s*#.*$/, ""));
    }
    if (block.some((entry) => /\bwrite(-all)?\b/.test(entry))) {
      problems.push(`${at(top)}: top-level permissions grant write; grant it per job instead`);
    }
  }

  lines.forEach((line, index) => {
    const uses = /^\s*(?:-\s+)?uses:\s*["']?([^"'\s#]+)["']?\s*(#.*)?$/.exec(line);
    if (uses) {
      const [, target = "", comment = ""] = uses;
      if (target.startsWith("./")) return;
      if (target.startsWith("docker://")) {
        if (!DOCKER_PIN.test(target))
          problems.push(`${at(index)}: ${target} is not pinned by digest`);
        return;
      }
      if (!SHA_PIN.test(target)) {
        problems.push(`${at(index)}: ${target} is not pinned by a commit SHA`);
      } else if (!VERSION_COMMENT.test(comment.trim())) {
        problems.push(`${at(index)}: ${target} has no release comment (\`# vX.Y.Z\`)`);
      }
      return;
    }
    for (const match of line.matchAll(REGISTRY_IMAGE)) {
      const rest = line.slice((match.index ?? 0) + match[0].length);
      if (!rest.startsWith("@sha256:")) {
        problems.push(`${at(index)}: image ${match[0]} is not pinned by digest`);
      }
    }
  });
  return problems;
}

function main(dir: string): void {
  const names = readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort();
  const problems = names.flatMap((name) =>
    checkWorkflow(join(dir, name), readFileSync(join(dir, name), "utf8")),
  );
  for (const problem of problems) console.error(`check-workflows: ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`check-workflows: ${names.length} workflows pinned and least-privileged`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv[2] ?? fileURLToPath(new URL("../.github/workflows", import.meta.url)));
}
