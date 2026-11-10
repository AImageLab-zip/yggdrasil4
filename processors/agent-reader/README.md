# Agent reader

An AI agent as an annotator: given an image and a task's named targets (with their guidelines), an
unmodified agent (Claude Code) finds each structure, prompts nnInteractive, checks the 3D result,
corrects it, and commits one mask per target with a confidence from 1 to 5. Every run leaves a
trace: tool calls, views, prompts, tokens, cost and time.

It builds on DKFZ's [nninteractive-agent](https://github.com/MIC-DKFZ/nninteractive-agent)
(Apache-2.0, see [NOTICE](NOTICE)), installed unmodified. What this package changes:

| Change | Why |
|---|---|
| `commit` requires `confidence` (1–5), recorded per object | the same self-rating human readers give (`confidenceOf`) |
| The `python` tool is off by default (`--mode parity`) | the agent has what a reader has in the viewer: views and prompts |
| The request is built from the task's target names and guidelines | agents read what readers read |
| A spending cap over a batch (`--budget`), and a cap per run | cost control without a provider-side limit |
| `trace.json` per run, with effort per target | cost and effort beside the annotations |

**State:** the file-based runner below works. The platform processor (jobs in, proposals and the
trace out, the data-egress opt-in) is not written yet.

## What leaves the machine

Rendered views of the image (slices, montages, projections, 3D renderings of masks) and the
request text go to the agent's model provider. Use it only on data that may be sent there.

## Running on files

```bash
ygg-agent-reader run --cases cases.json --out runs/pilot --budget 50 --per-run 4 \
    --model opus --key-file /secrets/anthropic-key
```

`cases.json`: `[{"id", "image", "description"?, "targets": [{"id", "name", "guideline"?, "hint"?}]}]`.
Each case gets a folder under `--out`: `request.txt`, `transcript.jsonl`, `ws/` (the tool server's
log, actions and snapshots), `masks/<target>.nii.gz` (each target as it was when last committed)
and `trace.json`. A case that has a `trace.json` is skipped, so a batch continues where it stopped.

**Budget.** `ledger.jsonl` in `--out` holds what each run cost, as the agent reports it (Claude
Code prices its own tokens). A run starts only while at least 0.50 USD is left, with a cap of
`--per-run` or what is left, whichever is smaller; a run that ends without a cost report is
counted at its cap. The total can pass `--budget` by nothing: the last run's cap is what was left.

## Container

```bash
docker build --build-arg BASE=yggdrasil4models-nninteractive-segmentation:latest -t ygg-agent-reader .
docker run --rm --gpus device=<GPU UUID> -v <state>:/state -v <data>:/data:ro -v <secrets>:/secrets:ro \
    ygg-agent-reader run --cases /data/cases.json --out /state/runs/pilot --budget 50 --key-file /secrets/anthropic-key
```

The reference masks of a study must not be mounted: the agent's tools read files it is given paths to.

## Tests

```bash
uv venv && uv pip install -e ".[dev]" && .venv/bin/pytest -q
```
