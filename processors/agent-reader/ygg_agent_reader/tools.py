"""The reader's tool set: nninteractive-agent's tools, changed in place before the server starts.

The base package dispatches through its own registry (`TOOLS`, `TOOLS_BY_NAME`), so the changes are
made there rather than in a copy that the dispatcher would not see.
"""

from __future__ import annotations

import dataclasses
import json
import time

from nninteractive_agent import tools as base
from nninteractive_agent.core.workspace import AgentError, AgentWorkspace, Result

CONFIDENCE = {
    "type": "integer",
    "minimum": 1,
    "maximum": 5,
    "description": "how sure you are that this mask is the requested structure and is "
    "delineated correctly: "
    "1 very unsure, 2 unsure, 3 moderately sure, 4 sure, 5 very sure",
}


def _commit(ws: AgentWorkspace, a: dict) -> Result:
    confidence = a.get("confidence")
    if isinstance(confidence, bool) or not isinstance(confidence, int) or not 1 <= confidence <= 5:
        raise AgentError(
            "commit needs `confidence`, an integer from 1 (very unsure) to 5 (very sure)"
        )
    name = ws.current.name if ws.current is not None else None
    result = ws.commit(
        a.get("notes", ""),
        a.get("keep_largest", False),
        a.get("min_component_size", 0),
        a.get("overlap"),
    )
    # Written only after a commit that succeeded; a re-commit of the same object adds a line, and
    # the last line of an object is its rating.
    ws.workdir.mkdir(parents=True, exist_ok=True)
    with open(ws.workdir / "confidence.jsonl", "a") as f:
        f.write(json.dumps({"object": name, "confidence": confidence, "time": time.time()}) + "\n")
    return result


def install(views3d: bool = True) -> None:
    """Change the base registry: `commit` asks for a confidence; `render3d` goes when views3d is
    off.
    The `python` tool is the base package's own switch (its --python off)."""
    commit = base.TOOLS_BY_NAME["commit"]
    if "confidence" not in commit.properties:
        changed = dataclasses.replace(
            commit,
            description=commit.description
            + " `confidence` is required: your honest rating of this object, used "
            "to decide which masks a person reviews.",
            properties={**commit.properties, "confidence": CONFIDENCE},
            required=[*commit.required, "confidence"],
            handler=_commit,
        )
        base.TOOLS[base.TOOLS.index(commit)] = changed
        base.TOOLS_BY_NAME["commit"] = changed
    if not views3d and "render3d" in base.TOOLS_BY_NAME:
        base.TOOLS.remove(base.TOOLS_BY_NAME.pop("render3d"))


def confidences(workdir) -> dict[str, int]:
    """{object name: its last rating} from a run's workspace."""
    out: dict[str, int] = {}
    path = workdir / "confidence.jsonl"
    for line in path.read_text().splitlines() if path.exists() else []:
        rec = json.loads(line)
        if rec.get("object"):
            out[rec["object"]] = int(rec["confidence"])
    return out
