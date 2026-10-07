# TotalSegmentator processor

The MVP's reference processor (architecture §15, deviation 5). It runs [TotalSegmentator](https://github.com/wasserth/TotalSegmentator)'s `total` task on CT series and posts one labelmap proposal per series.

- **Labels.** The labelmap holds the structures that the bound task defines as labels, named as TotalSegmentator's classes (`liver`, `spleen`, `kidney_left`, `vertebrae_L1`…). Other structures are left out.
- **Parameters.**
  - `fast` (default `true`) selects the 3 mm model, which is enough on a CPU.
  - `device` (`gpu` by default) falls back to the CPU when no GPU is present.
- **Image.** `Dockerfile` installs CPU PyTorch, TotalSegmentator 2.18.0 and the SDK. The weights are in the image, and TotalSegmentator's usage statistics are switched off.
- **Data.** Inputs are decrypted only inside the container's `/work`, while their job runs.

## Build

From the repository root:

```bash
docker build -f sdk/python-processor/examples/totalsegmentator/Dockerfile -t ygg-totalseg .
```

- **Smaller image:** `--build-arg TASKS=total_fast` keeps only the `fast` weights.
- **GPU image:** `--build-arg TORCH_INDEX=https://download.pytorch.org/whl/cu126` builds with CUDA PyTorch; run it with `--gpus all`.

## Manual test (CPU, `--fast`)

On the development stack (`make dev-up`, `make seed`, and the API on :8000 with `make dev-api`). Commands run from the repository root unless noted.

1. **Keys.** Generate the processor's keys:

   ```bash
   uv run ygg-processor keygen --keys /tmp/totalseg-keys.json > /tmp/totalseg-public.json
   ```

2. **Registration.** Register the processor on `seed-demo` as its admin. This publishes a manifest version with a `totalsegmentator-structures` labelmap task for these labels, signs the registration and saves the token:

   ```bash
   node scripts/processor.ts register \
     --descriptor sdk/python-processor/examples/totalsegmentator/descriptor.json \
     --keys /tmp/totalseg-public.json \
     --labels liver,spleen,kidney_left,kidney_right,aorta,vertebrae_L1 \
     --token-out /tmp/totalseg.token
   ```

3. **Data.** For a meaningful result, upload a real CT through the web app (Upload page, CT modality). Use public data only before G2, for example a TotalSegmentator sample CT. The seed's synthetic CT phantom also runs, but it has no anatomy to find. List the series with:

   ```bash
   node scripts/processor.ts series
   ```

4. **Job.** Create a manual run on one series:

   ```bash
   node scripts/processor.ts job --processor <registration ID> --series <series ID> \
     --parameters '{"fast": true, "device": "cpu"}'
   ```

5. **Run.** Process one job, then exit. `--network host` reaches the API and Garage on 127.0.0.1:

   ```bash
   docker run --rm --network host --user "$(id -u):$(id -g)" \
     -e YGG_PROCESSOR_URL=http://127.0.0.1:8000 \
     -e YGG_PROCESSOR_ID=<registration ID> \
     -e YGG_PROCESSOR_TOKEN="$(cat /tmp/totalseg.token)" \
     -e YGG_PROCESSOR_ROOT=<root printed by register> \
     -v /tmp/totalseg-keys.json:/secrets/processor-keys.json:ro \
     -v ygg-totalseg-state:/state \
     ygg-totalseg --once
   ```

6. **Check.** Show the decrypted log lines and the proposal:

   ```bash
   node scripts/processor.ts status --job <job ID>
   ```

   - The job is `succeeded`.
   - The log reads `series 1 of 1: N of 6 structures found`.
   - The result is a `totalsegmentator-structures` proposal whose segments name the structures found.
   - In the web app, the series' task panel shows the proposal, and Show draws it on the viewer.

Without Docker, the same function runs with `ygg-processor run totalseg_processor:process` in this directory, after `pip install torch torchvision TotalSegmentator` and the SDK with its `volumes` extra.
