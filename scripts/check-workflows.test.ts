import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkWorkflow } from "./check-workflows.ts";

const SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";

const workflow = (body: string, permissions = "permissions:\n  contents: read\n") =>
  `name: x\non: pull_request\n${permissions}\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n${body}`;

describe("checkWorkflow", () => {
  it("passes actions pinned by SHA with their release, local actions and pinned images", () => {
    const text = workflow(
      [
        `      - uses: actions/checkout@${SHA} # v7.0.1`,
        `      - uses: "github/codeql-action/init@${SHA}" # v4.30.0`,
        "      - uses: ./.github/actions/local",
        `      - uses: docker://alpine@sha256:${"a".repeat(64)}`,
        `      - run: docker run --rm ghcr.io/gitleaks/gitleaks:v8.28.0@sha256:${"b".repeat(64)} git`,
      ].join("\n"),
    );
    expect(checkWorkflow("ok.yml", text)).toEqual([]);
  });

  it("fails on tag-pinned actions, missing release comments and unpinned images", () => {
    const text = workflow(
      [
        "      - uses: actions/checkout@v7",
        `      - uses: actions/setup-node@${SHA}`,
        `      - uses: actions/cache@${SHA.slice(0, 12)} # v6`,
        "      - uses: docker://alpine:3.22",
        "      - run: docker run --rm ghcr.io/gitleaks/gitleaks:v8.28.0 git /repo",
      ].join("\n"),
    );
    expect(checkWorkflow("bad.yml", text)).toEqual([
      "bad.yml:10: actions/checkout@v7 is not pinned by a commit SHA",
      `bad.yml:11: actions/setup-node@${SHA} has no release comment (\`# vX.Y.Z\`)`,
      `bad.yml:12: actions/cache@${SHA.slice(0, 12)} is not pinned by a commit SHA`,
      "bad.yml:13: docker://alpine:3.22 is not pinned by digest",
      "bad.yml:14: image ghcr.io/gitleaks/gitleaks:v8.28.0 is not pinned by digest",
    ]);
  });

  it("requires top-level permissions that grant no write", () => {
    const step = `      - uses: actions/checkout@${SHA} # v7.0.1`;
    expect(checkWorkflow("none.yml", workflow(step, ""))).toEqual([
      "none.yml: no top-level permissions (add `permissions: contents: read`)",
    ]);
    expect(checkWorkflow("all.yml", workflow(step, "permissions: write-all\n"))).toEqual([
      "all.yml:3: top-level permissions grant write; grant it per job instead",
    ]);
    expect(
      checkWorkflow("w.yml", workflow(step, "permissions:\n  contents: read\n  packages: write\n")),
    ).toEqual(["w.yml:3: top-level permissions grant write; grant it per job instead"]);
    // A job may widen its own permissions.
    const job = workflow(`${step}\n    permissions:\n      contents: write`);
    expect(checkWorkflow("job.yml", job)).toEqual([]);
    expect(checkWorkflow("empty.yml", workflow(step, "permissions: {}\n"))).toEqual([]);
  });

  it("passes the repository's workflows", () => {
    const dir = fileURLToPath(new URL("../.github/workflows", import.meta.url));
    const problems = readdirSync(dir)
      .filter((name) => name.endsWith(".yml"))
      .flatMap((name) => checkWorkflow(name, readFileSync(`${dir}/${name}`, "utf8")));
    expect(problems).toEqual([]);
  });
});
