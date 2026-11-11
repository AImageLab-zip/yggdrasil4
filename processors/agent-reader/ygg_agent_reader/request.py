"""The request an agent gets: the task as a human reader sees it in the viewer.

A target is {"id", "name", "guideline"?, "hint"?}: the label's name and guideline text from the
project's manifest, word for word. `hint` (a voxel inside the target) exists only for the
ablation that separates finding a structure from delineating it.
"""

from __future__ import annotations

from pathlib import Path


def build(
    image: Path,
    targets: list[dict],
    description: str = "",
    guidelines: bool = True,
    may_be_absent: bool = False,
) -> str:
    lines = [f"This is {description or 'an image'}: {image}."]
    hinted = any(t.get("hint") for t in targets)
    lines.append(
        "Segment each of the following structures as its own object, named exactly by its id."
        + (
            " For each, a voxel inside it is given ([axis0, axis1, axis2], the coordinates "
            "your tools use)."
            if hinted
            else ""
        )
    )
    lines.append(
        "Work through them in this order and commit each object, with your confidence, before "
        "you start "
        "the next one:"
    )
    for t in targets:
        line = f"- {t['id']}: {t['name']}"
        if guidelines and t.get("guideline"):
            line += f". Annotation guideline: {t['guideline'].strip()}"
        if t.get("hint"):
            line += f" Contains voxel {list(t['hint'])}."
        lines.append(line)
    if may_be_absent:
        lines.append(
            "A structure of the list may be absent from this image (outside the field of "
            "view, or missing in "
            "this patient). If, after looking for it, you are sure it is not there, create no "
            "object for it "
            "and say so in your final answer."
        )
    lines.append("Save the result when you are done.")
    return "\n".join(lines)
