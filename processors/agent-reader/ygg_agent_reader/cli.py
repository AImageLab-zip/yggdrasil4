"""Run the agent reader on files, outside the platform (pilots, ablations, debugging).

    ygg-agent-reader run --cases cases.json --out runs/pilot --budget 50 --per-run 4 --key-file KEY

cases.json: [{"id", "image", "description"?, "targets": [{"id", "name", "guideline"?, "hint"?}]}].
A case with a trace.json in its folder is skipped, so an interrupted batch continues where it
stopped.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from .budget import Ledger
from .run import annotate


def main() -> None:
    ap = argparse.ArgumentParser(
        prog="ygg-agent-reader",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    sub = ap.add_subparsers(dest="command", required=True)
    r = sub.add_parser("run")
    r.add_argument("--cases", type=Path, required=True)
    r.add_argument("--out", type=Path, required=True)
    r.add_argument("--only", nargs="*", help="case ids (default: all)")
    r.add_argument("--limit", type=int, help="at most this many cases")
    r.add_argument("--model", default="opus")
    r.add_argument("--effort", default="medium")
    r.add_argument("--mode", choices=("parity", "python"), default="parity")
    r.add_argument("--no-views3d", action="store_true")
    r.add_argument("--no-guidelines", action="store_true")
    r.add_argument("--no-hints", action="store_true", help="drop the targets' hint voxels")
    r.add_argument("--server", default="local", help="'local' or an nninteractive-server URL")
    r.add_argument(
        "--budget", type=float, required=True, help="USD cap over the whole --out folder"
    )
    r.add_argument("--per-run", type=float, default=4.0, help="USD cap per case")
    r.add_argument("--max-minutes", type=float, default=45)
    r.add_argument("--key-file", type=Path, help="file holding the provider's API key")
    args = ap.parse_args()

    cases = json.loads(args.cases.read_text())
    if args.only:
        cases = [c for c in cases if c["id"] in args.only]
    ledger = Ledger(args.out / "ledger.jsonl", args.budget)
    done = 0
    for case in cases:
        run_dir = args.out / case["id"]
        if (run_dir / "trace.json").exists():
            continue
        if args.limit is not None and done >= args.limit:
            break
        allowance = ledger.allowance(args.per_run)
        if allowance is None:
            print(f"budget reached: {ledger.spent():.2f} of {args.budget:.2f} USD spent; stopping")
            break
        targets = [
            {k: v for k, v in t.items() if not (args.no_hints and k == "hint")}
            for t in case["targets"]
        ]
        trace = annotate(
            Path(case["image"]),
            targets,
            run_dir,
            model=args.model,
            effort=args.effort,
            mode=args.mode,
            views3d=not args.no_views3d,
            guidelines=not args.no_guidelines,
            description=case.get("description", ""),
            budget_usd=allowance,
            max_minutes=args.max_minutes,
            server=args.server,
            key_file=args.key_file,
        )
        ledger.add(case["id"], trace["cost_usd"], trace["cost_estimated"])
        done += 1
        segmented = sum(1 for t in trace["targets"] if t["objects"])
        print(
            f"{case['id']}: {segmented}/{len(targets)} targets, {trace['wall_s'] / 60:.1f} min, "
            f"{trace['cost_usd']:.2f} USD{' (estimated)' if trace['cost_estimated'] else ''}; "
            f"{ledger.spent():.2f} of {args.budget:.2f} spent",
            flush=True,
        )


if __name__ == "__main__":
    main()
