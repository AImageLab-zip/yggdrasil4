# SAM click-to-segment (interactive processor)

AImageLab's SAM-based click-to-segment model as an **interactive processor** of Yggdrasil 4:
a member arms **Smart segment (SAM)** (key S) on a labelmap or polygon task bound to it, clicks
inside an object on a slice of a CT or MR series (right-click outside it to correct, or drags a box
around it), and the mask comes back while they work, as a preview they accept (Enter) or discard
(Escape).

This directory holds the processor's **descriptor** (`descriptor.json`), which an installation
offers in its processor catalog and projects add to their manifest, and this README for the
session that implements it. **The model itself is not implemented here** (owner, 11 October
2026): it runs on a GPU machine with the SDK's interactive mode, implemented and activated later.

## What the platform gives it

- **Sessions** (`specs/processor/api-v1.md` §6): each session is a per-job job on one series. The
  SDK (`ygg-processor serve module:handle`) claims it, verifies the member's signed statement,
  downloads and decrypts the series into a per-session working directory, connects to the
  session's WebSocket and calls the handler once per member message, sealing what it returns
  (YGG1 1.5 §4.4). The server relays ciphertext only.
- **Prompts** (`segment` mode): `Prompt.of(message)` gives the prompt's `id`, the slice (`axis`
  0, 1 or 2 of the series' canonical `[i, j, k]` geometry and its `slice` index), the points
  (`x`, `y` along the other two axes in increasing order, `positive` false for a point outside)
  and an optional `box`. Every prompt holds all the points placed on that slice so far.
- **Answers**: `mask_message(prompt, mask, width, height, score=…)`, the mask one byte per pixel
  in the order `x + width·y` (`array.T.astype("uint8").tobytes()` of an `[x, y]` array), or
  `error_message(text, prompt.id)`.
- **Volumes**: `yggdrasil_processor.volumes.load_series(series, session.job)` reads the series as
  an `[i, j, k]` numpy array on its canonical geometry; `numpy.take(volume, slice, axis)` is the
  prompted slice, indexed `[x, y]`.

## Implementing it

Follow `sdk/python-processor/examples/region-grow/region_grow.py`, the CPU test processor with the
same interface:

1. **Load once per session.** On the first prompt, load the series and the model into
   `session.state` (the handler runs one message at a time per session; `--jobs N` serves N
   sessions at once in one process, so keep the model global and share it).
2. **Embed per slice.** SAM's image encoder is the expensive part: cache the embedding of each
   (axis, slice) in `session.state`, so further clicks on the same slice only run the prompt
   decoder (tens of milliseconds on a GPU).
3. **Window the slice** to the model's input: CT in a soft-tissue window (for example
   −160 to 240 HU) scaled to 0–255 and repeated to three channels; MR by percentiles.
4. **Prompts**: positive points as label 1, negative points as label 0, the box when given;
   with `multimask` (the parameter, `session.job.parameters["multimask"]`) ask for three masks
   and return the best scored, with its score.
5. **Answer** with `mask_message` on the slice's own grid (resize the model's output back to the
   slice's `width × height`).

Latency is shown to the member for every result, so keep the first answer under a second or two
after the series is loaded.

## Running it on a GPU machine

1. Build an image from `sdk/python-processor/docker/Dockerfile` with the SDK's `volumes` extra,
   PyTorch with CUDA and the model's weights inside the image; its command is
   `ygg-processor serve sam_click:handle --descriptor /app/descriptor.json`.
2. `ygg-processor keygen` on the machine (the keys stay there); give the public keys to the
   project's admin, who registers the processor from this descriptor (entry trigger
   `interactive`, outputs bound to the project's labelmap and polygon tasks) and hands back the
   registration ID, the token and the project's root.
3. Run the container with `--gpus all`, `YGG_PROCESSOR_URL`, `YGG_PROCESSOR_ID`,
   `YGG_PROCESSOR_TOKEN`, `YGG_PROCESSOR_ROOT`, the keys mounted read-only and a volume at
   `/state` for the trust file. It must reach the API over HTTPS and WebSockets (`wss://`).
4. In the workspace, open a CT series of the project in annotation mode (the session opens with
   the item), press S on a bound task and click: the status reads "Click inside the object…" once
   the processor opened the series. `node scripts/processor.ts register` binds the descriptor's
   outputs to the seed project's labelmap task as a tool.

The installation's superadmin can then offer the descriptor in the console's **Processors**
section with the image pinned by digest and a note saying who runs it.
