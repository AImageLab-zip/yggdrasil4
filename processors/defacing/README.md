# Head CT/MRI defacing (processor)

AImageLab's defacing of head CT and MRI as a **processor** of Yggdrasil 4 (WP-93, spec §7 step 4:
"Head CT/MRI defacing is offered as a processor"). It reads a head volume and returns the voxels to
remove (the face, and the ears when asked) as a **labelmap proposal** on the series' geometry.

This directory holds the processor's **descriptor** (`descriptor.json`), which an installation
offers in its processor catalog and projects add to their manifest, and this README for the
session that implements it. **The algorithm is not implemented here** (owner, 11 October 2026):
it runs on a GPU machine with the SDK, implemented and activated later.

## Why a mask, not a new series

The platform needs no new output type (decision of WP-93): the output is an ordinary
`ygg.segmentation.labelmap@1` with the label `face`, signed like every processor output and
reviewed like every proposal. The encrypted original stays untouched, so a wrong mask is never
destructive. Producing a defaced copy from an accepted mask (zeroing the voxels in a derived
series, or in the export) is a later platform step listed in WP-93's follow-ups.

## What the platform gives it

- **Jobs** (`specs/processor/api-v1.md`): per-job access to one volume series, triggered by hand
  or on upload (`triggers`). The SDK (`ygg-processor run defacing:process`) claims each job,
  verifies its statement, decrypts the series and seals what the function writes.
- **Volumes**: `yggdrasil_processor.volumes.load_series(series, job)` gives the `[i, j, k]` array
  on the series' canonical geometry (spacing and direction included, so the margin in
  millimetres can be converted to voxels); `labelmap_bytes(geometry, mask)` and
  `job.add_labelmap("face", series, …, {1: "face"})` write the proposal.
- **Parameters**: `ears` (boolean, default true) and `margin` (millimetres, default 5).

## Implementing it

Follow `sdk/python-processor/examples/threshold/threshold.py`, the CPU test processor with the
same interface (one labelmap per series; the end-to-end tests run it):

1. Load the series; CT in HU, MR by percentiles.
2. Find the head and the face: a published defacing model (for example a mask-based method in
   the spirit of `mri_deface`, `pydeface` or a learned face segmentation), run on the GPU.
3. Grow the face region by `margin` millimetres outward from the skin surface; add the ears when
   `ears` is set; keep the brain out of it (a brain mask, eroded).
4. Write the mask with `job.add_labelmap("face", series, labelmap_bytes(geometry, mask),
   {1: "face"})`, and log the number of voxels removed.

Bind the output to a labelmap task (asset or series level) of the project's head CT or MR entry
with a label `face`; readers check the proposal in the viewer (3D rendering helps) and accept it.

## Running it on a GPU machine

1. Build an image from `sdk/python-processor/docker/Dockerfile` with the SDK's `volumes` extra,
   PyTorch with CUDA and the model's weights inside the image; its command is
   `ygg-processor run defacing:process --descriptor /app/descriptor.json`.
2. `ygg-processor keygen` on the machine; the project's admin registers the processor from this
   descriptor with those public keys (per-job access) and hands back the registration ID, the
   token and the project's root.
3. Run the container with `--gpus all`, `YGG_PROCESSOR_URL`, `YGG_PROCESSOR_ID`,
   `YGG_PROCESSOR_TOKEN`, `YGG_PROCESSOR_ROOT` and the keys mounted read-only.

The installation's superadmin can then offer the descriptor in the console's **Processors**
section with the image pinned by digest and a note saying who runs it.
