"""Writes the decode matrix's codestreams that no codec of the DICOM image loader encodes (WP-106).

The loader's WASM codecs (run in Node by `matrix.ts`) have no 12-bit DCT encoder and no JPEG XL
recompression of a JPEG, so these two frames are generated once with imagecodecs (libjpeg-turbo 3
and libjxl, pinned below) and committed next to this script:

- `jpeg12.jpg`: a 12-bit JPEG Extended (process 4, SOF1) frame of `grey16` (values below 4096);
- `jxl-jpeg.jxl`: a JPEG XL recompression (transfer syntax 1.2.840.10008.1.2.4.111) of an 8-bit
  baseline JPEG of `grey8`.

Run from the repository root (needs network for the pinned packages once):

    uv run --no-project --python 3.13 --with imagecodecs==2025.8.2 --with numpy==2.3.3 \
        python -I apps/web/e2e/codestreams/generate.py

The pixel patterns are `grey16` and `grey8` of `matrix.ts`; keep them in step.
"""

from pathlib import Path

import imagecodecs
import numpy as np

WIDTH, HEIGHT = 40, 30
HERE = Path(__file__).resolve().parent

y, x = np.mgrid[0:HEIGHT, 0:WIDTH]
grey16 = (100 + 29 * x + 97 * y).astype(np.uint16)
grey8 = ((3 * x + 4 * y) & 0xFF).astype(np.uint8)
if int(grey16.max()) >= 4096:
    raise SystemExit("grey16 exceeds 12 bits")

jpeg12 = imagecodecs.jpeg8_encode(grey16, level=95, bitspersample=12)
if jpeg12.find(b"\xff\xc1\x00\x0b\x0c") < 0:
    raise SystemExit("expected a 12-bit SOF1 frame")
(HERE / "jpeg12.jpg").write_bytes(jpeg12)

baseline = imagecodecs.jpeg8_encode(grey8, level=95)
(HERE / "jxl-jpeg.jxl").write_bytes(imagecodecs.jpegxl_encode_jpeg(baseline))

err12 = np.abs(imagecodecs.jpeg8_decode(jpeg12).astype(int) - grey16).max()
print(f"jpeg12.jpg {len(jpeg12)} bytes, max error {err12}")
print(f"jxl-jpeg.jxl {(HERE / 'jxl-jpeg.jxl').stat().st_size} bytes")
