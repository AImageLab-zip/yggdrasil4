---
name: wp
description: Execute one Yggdrasil 4 work package (the next available one, or the number given) in this context-clean session — orient, implement, verify, write handoff notes, open the PR and merge it when CI is green.
argument-hint: "[WP number, e.g. 07]"
disable-model-invocation: true
---

You are executing **one** work package of the Yggdrasil 4 plan in a fresh session. Requested WP: `$ARGUMENTS`.

If no WP was given, pick the first row in `docs/plan/README.md` whose status is `todo` or `partial` and whose dependencies are all `done` or `done-with-followups`. If none qualifies, report which WPs are blocked and on what, then stop.

Follow the session protocol in `docs/plan/README.md` exactly:

1. **Orient.**
   - Read, in this order:
     1. `docs/plan/README.md`;
     2. the WP file `docs/plan/wp-NN-*.md` (or `g1-gate.md`);
     3. `docs/architecture.md`;
     4. only the spec sections the WP cites;
     5. the **handoff notes of every dependency**.
   - Reconcile the WP file with those notes. If they conflict, adjust the scope and say how.
   - State the plan for this session in a few lines before coding.
2. **Prepare.**
   - Run `git switch main && git pull`.
   - Create branch `wp/NN-short-slug`.
   - Run `make setup && make dev-up`.
   - Mark the WP `in-progress` in the status table and in the WP file.
3. **Implement** the WP's scope and nothing beyond it.
   - Respect `docs/architecture.md` and the invariants in `CLAUDE.md`. If a decision must change, edit `docs/architecture.md` in the same PR with the reason.
   - Check installed library versions' types and docs before using an API.
   - Commit in small steps with `git commit -s -m "wp-NN: …"`.
4. **Verify.**
   - Run `make check` and every acceptance item in the WP file.
   - Report actual results only. A check you did not run is not passed.
5. **Hand off.**
   - Fill in the WP's *Handoff notes*: what now exists (key files and modules), new commands, deviations and why, follow-ups, gotchas.
   - Set the status: `done`, `done-with-followups`, or `partial` with an exact list of what remains.
   - Update `CLAUDE.md` only for new commands or invariants.
6. **Land.**
   - Run `git push -u origin HEAD`.
   - Run `gh pr create`. The body covers: summary, verification (commands and results), handoff highlights.
   - Run `gh pr checks --watch`.
   - When every check is green, run `gh pr merge --squash --delete-branch`, then `git switch main && git pull`.
   - If a check fails, fix it and push again. If you cannot, leave the PR open and explain why.
   - Never merge a red PR.
7. **Report.** Summarise what was built and how it was verified, give the PR link, and name the next available WP.

If the WP is larger than this session can finish, complete a coherent subset that keeps `main` green, then mark the WP `partial` with a precise remaining list rather than stopping mid-change.
