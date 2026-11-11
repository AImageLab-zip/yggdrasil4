"""One run: an agent segments the targets of one image; what it did and what it cost is the trace.

    result = annotate(image, targets, out_dir, model="opus", budget_usd=3.0)

Layout of `out_dir`: request.txt (what the agent was asked), transcript.jsonl (the agent's own
log: every message, tool call and its token usage), plugin/ (the skill and tool server
configuration it ran with), ws/ (the tool server's workspace: log.jsonl with every tool call, its
arguments, answer and duration; actions.jsonl with every prompt and commit, timed; renders/ with
every image sent to the model; snapshots/ with the mask after each action; confidence.jsonl; the
saved instance map), masks/<target id>.nii.gz (each target's object as it was when last
committed), trace.json (the summary: versions, cost, tokens, minutes, and per target its
prompts, views, images, tool seconds, elapsed seconds and confidence).
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path

import numpy as np

from . import plugin, request, tools

TOOL_PREFIX = "mcp__plugin_nninteractive_nninteractive__"
PROMPTS = ("point", "bbox", "scribble")
VIEWS = ("view", "montage", "projection", "render3d", "image_info", "load_image")
INSTRUCTIONS = (
    "You segment images with the nninteractive tools. Before the first nninteractive tool "
    "call, load the "
    "nninteractive:nninteractive-segmentation skill and follow it. Work autonomously: there "
    "is no human to "
    "answer questions during the run."
)


def _command(
    prompt: str, plugin_dir: Path, model: str, effort: str, budget_usd: float | None
) -> list[str]:
    cmd = [
        "claude",
        "-p",
        prompt,
        "--plugin-dir",
        str(plugin_dir),
        "--add-dir",
        str(plugin_dir),
        "--model",
        model,
        "--effort",
        effort,
        "--append-system-prompt",
        INSTRUCTIONS,
        "--permission-mode",
        "dontAsk",
        # The agent works only through its tools: no shell, no file writes, no network.
        "--allowedTools",
        f"{TOOL_PREFIX}*",
        "Skill",
        "Read",
        "ToolSearch",
        "Agent",
        "--disallowedTools",
        "Bash",
        "Monitor",
        "Write",
        "Edit",
        "WebFetch",
        "WebSearch",
        "--output-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
    ]
    return cmd + (["--max-budget-usd", f"{budget_usd:.2f}"] if budget_usd else [])


def _belongs(name: str | None, target_id: str) -> bool:
    return bool(name) and (name == target_id or name.startswith(target_id + "_"))


def committed_masks(ws: Path, shape: tuple) -> dict[int, tuple[str, np.ndarray]]:
    """{object id: (name, mask at its last commit)} from the workspace's action log and snapshots.

    The mask at commit, not the saved instance map: a later object that takes voxels from an
    earlier one (a tumour inside the liver) must not count against the earlier one.
    """
    last, names = {}, {}
    log = ws / "actions.jsonl"
    for line in log.read_text().splitlines() if log.exists() else []:
        rec = json.loads(line)
        if rec.get("action") == "commit" and rec.get("snapshot"):
            last[rec["id"]], names[rec["id"]] = rec["snapshot"], rec.get("object")
        elif rec.get("action") == "delete_object":
            last.pop(rec.get("id"), None)
    out = {}
    for oid, snap in last.items():
        with np.load(ws / snap) as z:
            bbox, crop_shape = z["bbox"].tolist(), tuple(int(s) for s in z["shape"])
            crop = (
                np.unpackbits(z["bits"], count=int(np.prod(crop_shape)))
                .reshape(crop_shape)
                .astype(bool)
            )
        mask = np.zeros(shape, bool)
        mask[tuple(slice(lo, hi) for lo, hi in bbox)] = crop
        out[oid] = (names[oid], mask)
    return out


def _effort(ws: Path, targets: list[dict]) -> dict[str, dict]:
    """Per target, from the tool log: prompts, views (tool calls that returned images), images and
    seconds, each tool call counted for the object open when it was made."""
    log = ws / "log.jsonl"
    entries = [json.loads(x) for x in log.read_text().splitlines()] if log.exists() else []
    per: dict[str, Counter] = {t["id"]: Counter() for t in targets}
    current = None
    for e in entries:
        if e.get("tool") == "new_object" and not e.get("error"):
            current = next(
                (t["id"] for t in targets if _belongs((e.get("args") or {}).get("name"), t["id"])),
                None,
            )
        elif e.get("tool") == "edit_object" and not e.get("error"):
            current = None  # the object is named by id here; its calls are left unattributed
        if current is not None:
            c = per[current]
            c["seconds"] += float(e.get("seconds") or 0)
            c["tool_calls"] += 1
            c["images"] += int(e.get("images") or 0)
            if e.get("tool") in PROMPTS and not (e.get("args") or {}).get("preview"):
                c["prompts"] += 1
            if e.get("tool") in VIEWS:
                c["views"] += 1
        if e.get("tool") in ("commit", "discard") and not e.get("error"):
            current = None
    return {k: dict(v) for k, v in per.items()}


def elapsed_per_target(ws: Path, targets: list[dict]) -> dict[str, float]:
    """Seconds the agent spent on each target, from the workspace's action log: from the commit
    before (for the first target, from its first action) to the target's own commit, so the time
    includes finding the structure, looking and thinking, not only the tools' run time. A target
    committed again later (re-opened and corrected) adds that time too."""
    log = ws / "actions.jsonl"
    out = {t["id"]: 0.0 for t in targets}
    boundary = None
    for line in log.read_text().splitlines() if log.exists() else []:
        rec = json.loads(line)
        when = rec.get("time")
        if not isinstance(when, (int, float)):
            continue
        if boundary is None:
            boundary = when
        if rec.get("action") == "commit":
            target = next((t["id"] for t in targets if _belongs(rec.get("object"), t["id"])), None)
            if target is not None:
                out[target] += when - boundary
            boundary = when
    return {k: round(v, 1) for k, v in out.items()}


def versions(transcript_path: Path) -> dict:
    """What ran: the agent CLI (from its transcript) and the packages of this environment."""
    from importlib import metadata

    out: dict = {}
    for line in transcript_path.read_text().splitlines() if transcript_path.exists() else []:
        try:
            m = json.loads(line)
        except json.JSONDecodeError:
            continue
        if m.get("type") == "system" and m.get("subtype") == "init":
            out.update(claude_code=m.get("claude_code_version"), model=m.get("model"))
            break
    for package in ("ygg-agent-reader", "nninteractive-agent", "nnInteractive", "torch"):
        try:
            out[package] = metadata.version(package)
        except metadata.PackageNotFoundError:
            out[package] = None
    return out


def read_transcript(path: Path) -> dict:
    """Cost, tokens, turns and tool calls from Claude Code's stream-json transcript."""
    out: dict = {"cost_usd": None, "turns": None}
    usage, calls = Counter(), Counter()
    for line in path.read_text().splitlines() if path.exists() else []:
        try:
            m = json.loads(line)
        except json.JSONDecodeError:
            continue
        if m.get("type") == "assistant":
            for block in m.get("message", {}).get("content", []):
                if block.get("type") == "tool_use":
                    calls[block["name"].replace(TOOL_PREFIX, "")] += 1
        elif m.get("type") == "result":
            out.update(
                cost_usd=m.get("total_cost_usd"),
                turns=m.get("num_turns"),
                stop=m.get("subtype"),
                models=m.get("modelUsage"),
            )
            usage.update({k: v for k, v in (m.get("usage") or {}).items() if isinstance(v, int)})
    out.update(tokens=dict(usage), tool_calls=dict(calls.most_common()))
    return out


def annotate(
    image: Path,
    targets: list[dict],
    out_dir: Path,
    *,
    model: str = "opus",
    effort: str = "medium",
    mode: str = "parity",
    views3d: bool = True,
    guidelines: bool = True,
    description: str = "",
    budget_usd: float | None = None,
    max_minutes: float = 45,
    server: str = "local",
    key_file: Path | None = None,
    may_be_absent: bool = False,
) -> dict:
    """Run the agent on one image. Returns the trace (also written to out_dir/trace.json)."""
    import SimpleITK as sitk

    out_dir.mkdir(parents=True, exist_ok=True)
    ws = out_dir / "ws"
    prompt = request.build(image, targets, description, guidelines, may_be_absent)
    (out_dir / "request.txt").write_text(prompt + "\n")
    plugin_dir = plugin.build(out_dir / "plugin")

    env = {
        k: v
        for k, v in os.environ.items()
        if k not in ("CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT")
        and not k.startswith("CLAUDE_CODE_")
    }
    env["PATH"] = os.pathsep.join(
        [str(Path(sys.executable).parent), env.get("PATH", "")]
    )  # ygg-agent-reader-mcp
    env.update(
        NNINTERACTIVE_AGENT_WORKDIR=str(ws),
        NNINTERACTIVE_AGENT_SNAPSHOTS="1",
        NNINTERACTIVE_SERVER_URL=server,
        NNINTERACTIVE_AGENT_PYTHON="full" if mode == "python" else "off",
        YGG_AGENT_VIEWS3D="1" if views3d else "0",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
    )
    if key_file is not None:
        env["ANTHROPIC_API_KEY"] = key_file.read_text().strip()

    started, timed_out = time.time(), False
    with open(out_dir / "transcript.jsonl", "w") as f:
        # The command is this module's own list (no shell); the request is one argument of it.
        proc = subprocess.Popen(  # noqa: S603
            _command(prompt, plugin_dir, model, effort, budget_usd),
            cwd=out_dir,
            env=env,
            stdout=f,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
        )
        while proc.poll() is None:
            time.sleep(5)
            if time.time() - started > max_minutes * 60:
                timed_out = True
                proc.terminate()
                try:
                    proc.wait(timeout=30)
                except subprocess.TimeoutExpired:
                    proc.kill()
    wall = time.time() - started

    transcript = read_transcript(out_dir / "transcript.jsonl")
    cost, estimated = transcript.pop("cost_usd"), False
    if cost is None:
        # No final report (killed, crashed, or never started). The run's cap bounds what it spent;
        # counting the cap keeps the ledger on the safe side.
        cost, estimated = float(budget_usd or 0.0), True

    reference = sitk.ReadImage(str(image))
    shape = sitk.GetArrayFromImage(reference).shape
    masks_dir = out_dir / "masks"
    masks_dir.mkdir(exist_ok=True)
    committed = committed_masks(ws, shape)
    ratings, effort_per_target = tools.confidences(ws), _effort(ws, targets)
    elapsed = elapsed_per_target(ws, targets)
    rows = []
    for t in targets:
        mine = [(name, m) for name, m in committed.values() if _belongs(name, t["id"])]
        row = {
            "id": t["id"],
            "objects": len(mine),
            "voxels": 0,
            "confidence": None,
            "elapsed_s": elapsed.get(t["id"], 0.0),
            **effort_per_target.get(t["id"], {}),
        }
        if mine:
            mask = np.any([m for _, m in mine], axis=0)
            img = sitk.GetImageFromArray(mask.astype(np.uint8))
            img.CopyInformation(reference)
            sitk.WriteImage(img, str(masks_dir / f"{t['id']}.nii.gz"), useCompression=True)
            rated = [ratings[name] for name, _ in mine if name in ratings]
            row.update(voxels=int(mask.sum()), confidence=min(rated) if rated else None)
        rows.append(row)

    trace = {
        "image": str(image),
        "agent": "claude-code",
        "model": model,
        "effort": effort,
        "mode": mode,
        "views3d": views3d,
        "guidelines": guidelines,
        "server": server,
        "started": time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime(started)),
        "wall_s": round(wall),
        "timeout": timed_out,
        "exit": proc.returncode,
        "cost_usd": cost,
        "cost_estimated": estimated,
        "budget_usd": budget_usd,
        "versions": versions(out_dir / "transcript.jsonl"),
        **transcript,
        "targets": rows,
    }
    (out_dir / "trace.json").write_text(json.dumps(trace, indent=2) + "\n")
    return trace
