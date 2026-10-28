# SAM 2 video propagation

An example propagation processor (architecture §24). It reads a reader's masks of video frames and follows the objects through the video with [SAM 2.1](https://github.com/facebookresearch/sam2), Meta's video segmentation model. It writes a mask proposal on each frame the bound task annotates. A reader then takes them all at once ("Start from this job's masks on n frames").

## How it works

- **Inputs.** The input `prompt` is the masks of video frames (`ygg.segmentation.labelmap@1`, drafts too) of the task the manifest binds it to. Each video in the job's series is one propagation. Its prompts are its frames' masks, one per frame: when several readers masked a frame, the mask modified last is used. Each label is one object for SAM 2.
- **Outputs.** The output `masks` is bound to a labelmap task on videos, usually the same task as the input. It writes one mask per annotated frame (the task's `frameRate`; every frame when it has none), skipping the prompts' own frames and frames where nothing was found. The objects are followed `frames` frames before the first prompt and after the last. Each mask has the labels found on its frame, matched to the task's labels by ID, and names its prompts in `derivedFrom`. All masks of one job are one propagation.
- **Parameters.**
  - `frames` (default 300) bounds how far the objects are followed, and so the time and memory a job takes.
  - `device` (`gpu` by default) falls back to the CPU when no GPU is present.
  - On a CPU, the tiny model takes a few seconds per frame (about 6 s per frame on a desktop CPU), so keep `frames` small there.
- **Image.** The `Dockerfile` installs:
  - CPU PyTorch;
  - SAM 2 at a fixed commit, without its CUDA extension (SAM 2 runs without it);
  - PyAV, which decodes the frames;
  - the SDK.

  It downloads the SAM 2.1 tiny checkpoint at build time and checks its SHA-256, so nothing is fetched at run time.
  - `--build-arg MODEL=small` (or `base_plus`, `large`) with that checkpoint's `CHECKPOINT_SHA256` takes a larger model.
  - `--build-arg TORCH_INDEX=https://download.pytorch.org/whl/cu126` builds a GPU image; run it with `--gpus all`.
- **Data.** Inputs are decrypted, and the frames decoded as JPEG files, only inside the container's `/work`, while their job runs.

Nothing in CI or `make check` builds this image or downloads its weights. The SDK's `tests/test_sam2_video_example.py` checks the processor with a stand-in for the model.

## Build

From the repository root:

```bash
docker build -f sdk/python-processor/examples/sam2-video/Dockerfile -t ygg-sam2-video .
```

## Manual test

The opt-in end-to-end test runs the whole path on the suite's stack (after `make dev-up`):

1. It uploads a video.
2. A reader masks an object on one frame.
3. The reader runs the processor from the workspace.
4. The image runs once.
5. The reader starts from its masks on every frame.

```bash
YGG_SAM2_VIDEO=/data/clip.mp4 YGG_SAM2_POINT=320,240 \
  pnpm --filter @yggdrasil/web exec playwright test e2e/sam2-video.spec.ts --retries 0
```

- `YGG_SAM2_VIDEO` is an MP4 or WebM file of public data.
- `YGG_SAM2_POINT` is a pixel of the first frame inside the object to follow, where the test paints its prompt (the frame's centre by default).
- `YGG_SAM2_IMAGE` names the image (`ygg-sam2-video` by default).
- `YGG_SAM2_GPU=1` runs the container with `--gpus all`.
