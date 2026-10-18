# Volume projection (a derived series)

The example processor of **derived series** (spec §10, architecture §39). It reads volume series (`ygg.volume@1`), one job per series, and writes one 8-bit greyscale PNG per series as a **new series of `ygg.image2d@1`** next to the volume, in the same study. The volume is never changed.

| Parameter | Values | Default |
| --- | --- | --- |
| `mode` | `mip` (maximum along each ray), `mean` (a radiograph-like ray sum), `panoramic` (a dental panoramic-style picture: the maximum through a horseshoe-shaped band of each axial plane, unrolled from the patient's right to left) | `mip` |
| `view` | `frontal`, `lateral` or `axial`: the direction of the rays for `mip` and `mean` | `frontal` |

The panoramic mode is a geometric approximation (a fixed half-ellipse placed in the front half of each axial plane), not a fitted dental arch: good enough to show the feature on a CBCT, not a diagnostic panoramic.

## The project's manifest

The descriptor's output `projection` has `kind: series` and `modality: ygg.image2d@1`. The manifest entry binds it to a modality entry of that plugin, which must accept PNG:

```json
{
  "modalities": [
    { "id": "cbct", "plugin": "ygg.volume@1", "name": "CBCT" },
    { "id": "panoramic", "plugin": "ygg.image2d@1", "name": "Panoramic", "formats": ["png"] }
  ],
  "processors": [
    {
      "id": "projection",
      "trigger": "on-upload",
      "access": "per-job",
      "outputs": [{ "output": "projection", "modality": "panoramic" }]
    }
  ]
}
```

The setup wizard's Processors step makes this binding itself when "Add from a descriptor file" finds a modality entry of the output's plugin. With the `on-upload` trigger every uploaded volume gets its projection, and the processors that read pictures then run on the projection in turn (chaining, started by the browser of a member allowed to run processors).

## Run it

As any SDK processor (see the SDK's README): generate keys, register it from the project's Processors page with `descriptor.json`, then

```bash
uv run ygg-processor run projection:process --descriptor descriptor.json --root <project root>
```

from this folder, with `YGG_PROCESSOR_URL`, `YGG_PROCESSOR_ID`, `YGG_PROCESSOR_TOKEN` and `YGG_PROCESSOR_KEYS` set. It needs the SDK's `volumes` extra (numpy, nibabel, pydicom).

## What leaves the machine

The picture and its metadata, encrypted under fresh keys sealed to the project key and signed with the processor's Ed25519 key (YGG1 1.8): the series' metadata names its source series, the processor and the job, which members' browsers check against what the server lists. Members see the series once the job succeeded, with a "derived from … by …" badge. It is plain data, not a proposal: members who may delete series delete it, and deleting the volume deletes it too.

Tests: `apps/api/tests/test_processor_sdk.py` (`test_the_projection_example_writes_a_derived_series`) and `apps/web/e2e/derived-series.spec.ts`.
