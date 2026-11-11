"""The Claude Code plugin of a run: the base package's (skill and verifier agent), with the MCP
server replaced by this package's and the skill extended by the reader's rules."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

from nninteractive_agent.skill import PLUGIN_DIR

RULES = """

## Confidence (required by this installation)

`commit` takes a required `confidence` from 1 to 5: how sure you are that the mask is the requested
structure and is delineated correctly (1 very unsure, 2 unsure, 3 moderately sure, 4 sure, 5 very
sure). Rate after your last check of the object, honestly: a person reviews the masks you rate low,
so a low rating on a doubtful mask is more useful than a high one. A structure you could not find
with certainty, a boundary you could not see, a thin structure you could not follow to its end, or
a result you could not improve after corrections are reasons for 1 to 3.
"""


def build(target: Path) -> Path:
    """Write the run's plugin into `target` and return it."""
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(PLUGIN_DIR, target)
    (target / ".mcp.json").write_text(
        json.dumps(
            {"mcpServers": {"nninteractive": {"command": "ygg-agent-reader-mcp", "args": []}}},
            indent=2,
        )
    )
    for skill in (target / "skills").glob("*/SKILL.md"):
        skill.write_text(skill.read_text().rstrip() + RULES)
    return target
