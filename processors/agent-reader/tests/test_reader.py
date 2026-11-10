import json

import pytest

from ygg_agent_reader import request, run, tools
from ygg_agent_reader.budget import Ledger


def test_ledger_caps_spending(tmp_path):
    ledger = Ledger(tmp_path / "ledger.jsonl", 10)
    assert ledger.allowance(4) == 4
    ledger.add("a", 4)
    ledger.add("b", 3.2, estimated=True)
    assert ledger.spent() == pytest.approx(7.2) and ledger.allowance(4) == pytest.approx(2.8)
    ledger.add("c", 2.5)
    assert ledger.allowance(4) is None  # 0.3 left: under the floor
    # A second ledger on the same file sees what was spent.
    assert Ledger(tmp_path / "ledger.jsonl", 10).left() == pytest.approx(0.3)


def test_request_carries_names_guidelines_and_hints(tmp_path):
    targets = [{"id": "left-iac", "name": "left inferior alveolar canal", "guideline": "From the mandibular foramen."},
               {"id": "pulp", "name": "dental pulp", "hint": (1, 2, 3)}]
    text = request.build(tmp_path / "scan.nii.gz", targets, "a dental CBCT")
    assert "- left-iac: left inferior alveolar canal. Annotation guideline: From the mandibular foramen." in text
    assert "Contains voxel [1, 2, 3]" in text and "a voxel inside it is given" in text
    plain = request.build(tmp_path / "scan.nii.gz", targets[:1], guidelines=False)
    assert "guideline" not in plain and "voxel inside" not in plain


def test_commit_requires_a_confidence(tmp_path):
    from nninteractive_agent import tools as base
    from nninteractive_agent.core.workspace import AgentError

    tools.install(views3d=False)
    tools.install(views3d=False)  # installing twice changes nothing more
    commit = base.TOOLS_BY_NAME["commit"]
    assert "confidence" in commit.required and commit.input_schema["properties"]["confidence"]["maximum"] == 5
    assert "render3d" not in base.TOOLS_BY_NAME and all(t.name != "render3d" for t in base.TOOLS)
    assert sum(t.name == "commit" for t in base.TOOLS) == 1

    class Workspace:
        workdir = tmp_path
        current = type("Current", (), {"name": "liver"})()

        def commit(self, *a):
            return "committed"

    for bad in (None, 0, 6, "4", True, 2.5):
        with pytest.raises(AgentError):
            commit.handler(Workspace(), {"confidence": bad})
    assert not (tmp_path / "confidence.jsonl").exists()
    assert commit.handler(Workspace(), {"confidence": 2}) == "committed"
    commit.handler(Workspace(), {"confidence": 4})
    assert tools.confidences(tmp_path) == {"liver": 4}  # the last rating of an object counts


def test_effort_is_counted_per_target(tmp_path):
    entries = [
        {"tool": "load_image", "args": {}, "seconds": 9, "images": 3},
        {"tool": "new_object", "args": {"name": "liver"}, "seconds": 0.1},
        {"tool": "scribble", "args": {"preview": True}, "seconds": 1, "images": 1},
        {"tool": "scribble", "args": {}, "seconds": 2, "images": 1},
        {"tool": "view", "args": {}, "seconds": 1, "images": 3},
        {"tool": "commit", "args": {"confidence": 5}, "seconds": 0.5},
        {"tool": "new_object", "args": {"name": "tumour_2"}, "seconds": 0.1},
        {"tool": "point", "args": {}, "seconds": 1, "images": 1},
        {"tool": "commit", "args": {}, "seconds": 0.1, "error": True},
        {"tool": "point", "args": {}, "seconds": 1, "images": 1},
        {"tool": "commit", "args": {"confidence": 2}, "seconds": 0.1},
        {"tool": "save", "args": {}, "seconds": 1},
    ]
    (tmp_path / "log.jsonl").write_text("\n".join(map(json.dumps, entries)))
    per = run._effort(tmp_path, [{"id": "liver"}, {"id": "tumour"}])
    assert per["liver"]["prompts"] == 1 and per["liver"]["views"] == 1 and per["liver"]["images"] == 5
    assert per["tumour"]["prompts"] == 2 and per["tumour"]["tool_calls"] == 5


def test_transcript_cost_and_tools(tmp_path):
    lines = [
        {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": run.TOOL_PREFIX + "view"}]}},
        {"type": "result", "subtype": "success", "total_cost_usd": 1.25, "num_turns": 7,
         "usage": {"input_tokens": 10, "output_tokens": 5, "cache_read_input_tokens": 100}},
    ]
    path = tmp_path / "transcript.jsonl"
    path.write_text("not json\n" + "\n".join(map(json.dumps, lines)))
    t = run.read_transcript(path)
    assert t["cost_usd"] == 1.25 and t["turns"] == 7 and t["tool_calls"] == {"view": 1}
    assert t["tokens"]["cache_read_input_tokens"] == 100
    assert run.read_transcript(tmp_path / "missing.jsonl")["cost_usd"] is None


def test_label_volume_keeps_the_smaller_structure(tmp_path):
    import numpy as np

    from ygg_agent_reader.processor import label_volume, targets_of

    liver = np.zeros((4, 4, 4), bool)
    liver[:3] = True
    tumour = np.zeros((4, 4, 4), bool)
    tumour[1, 1:3, 1:3] = True
    empty = np.zeros((4, 4, 4), bool)
    volume, segments = label_volume({"tumour": tumour, "liver": liver, "vein": empty}, ["liver", "tumour", "vein", "absent"], (4, 4, 4))
    assert segments == {1: "liver", 2: "tumour"}
    assert (volume == 2).sum() == 4 and (volume == 1).sum() == 48 - 4 and volume[3].sum() == 0
    # A structure wholly covered by smaller ones gets no segment.
    volume, segments = label_volume({"a": tumour, "b": tumour.copy()}, ["a", "b"], (4, 4, 4))
    assert len(segments) == 1

    task = {"id": "seg", "config": {"labels": [{"id": "liver", "name": "Liver", "guideline": "Whole organ."},
                                               {"id": "tumour", "name": "Tumour"}]}}
    assert targets_of(task, None)[0] == {"id": "liver", "name": "Liver", "guideline": "Whole organ."}
    assert [t["id"] for t in targets_of(task, ["tumour"])] == ["tumour"]
    with pytest.raises(ValueError):
        targets_of(task, ["spleen"])


def test_processor_refuses_without_consent():
    from ygg_agent_reader.processor import process

    class Job:
        parameters = {"sendViews": False}

        def targets_as(self, kind):
            raise AssertionError("nothing may be read before the consent check")

    with pytest.raises(ValueError, match="sendViews"):
        process(Job())
