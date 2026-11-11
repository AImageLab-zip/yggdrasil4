"""A spending cap kept in a file: every run adds a line, and a run starts only while money is left.

The amounts are the agent's own cost reports (Claude Code prices its tokens), or the run's cap when
a run ended without a report, so the ledger never undercounts. It is approximate, not a bill.
"""

from __future__ import annotations

import json
from pathlib import Path


class Ledger:
    def __init__(self, path: Path, cap_usd: float):
        self.path, self.cap = path, float(cap_usd)

    def spent(self) -> float:
        if not self.path.exists():
            return 0.0
        return sum(
            float(json.loads(line)["usd"])
            for line in self.path.read_text().splitlines()
            if line.strip()
        )

    def left(self) -> float:
        return max(self.cap - self.spent(), 0.0)

    def allowance(self, per_run_usd: float, floor_usd: float = 0.5) -> float | None:
        """What the next run may spend: the per-run cap or what is left, whichever is smaller;
        None when less than `floor_usd` is left (too little for a run to do anything)."""
        left = self.left()
        return None if left < floor_usd else min(per_run_usd, left)

    def add(self, run: str, usd: float, estimated: bool = False) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.path, "a") as f:
            f.write(
                json.dumps({"run": run, "usd": round(float(usd), 4), "estimated": estimated}) + "\n"
            )
