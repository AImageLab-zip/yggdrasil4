# Volume geometry v1

Status: v1, frozen at gate G1 (`specs-v1.0.0`). Schema: [`volume-v1.schema.json`](volume-v1.schema.json) (`urn:ygg:schema:geometry:volume:1`).

This document defines **one canonical geometry per volumetric series**, how to compute it from DICOM, NIfTI and NRRD, the coordinate spaces used by annotation selectors, and the layout of labelmaps. The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

Viewers, ingest, labelmap tools and processors all use this definition, so a voxel index means the same thing everywhere. Shared test vectors for §3 to §5 are in [`vectors/volume-v1.json`](vectors/volume-v1.json) (informative).

## 1. Coordinate spaces

- **Patient (LPS).** Millimetres in the DICOM patient coordinate system: +x towards the patient's left, +y posterior, +z superior. Selector space `patient-LPS`.
- **Voxel (index).** Continuous coordinates `[i, j, k]` in a volume's canonical geometry. **Integer values are voxel centres**: voxel `[i, j, k]` covers `[i − ½, i + ½] × [j − ½, j + ½] × [k − ½, k + ½]`. Selector space `voxel`.
- **Pixel.** Continuous coordinates `[x, y]` on one frame of a 2D asset. x is the column (increasing to the right) and y the row (increasing downwards). **Integer values are pixel centres**, so `[0, 0]` is the centre of the top-left pixel and the image spans `[−½, W − ½] × [−½, H − ½]`. Selector space `pixel`.

Exporters convert to other conventions (for example COCO's corner origin) at export time.

## 2. Canonical geometry

A geometry is `{ dimensions, spacing, origin, direction }` (see the schema):

```
LPS(i, j, k) = origin + i·spacing[0]·direction[0] + j·spacing[1]·direction[1] + k·spacing[2]·direction[2]
```

- `dimensions` are the voxel counts along i, j and k; i varies fastest in memory.
- `origin` is the LPS centre of voxel `[0, 0, 0]`.
- `direction[a]` is the unit LPS vector of index axis a. The three vectors MUST be orthonormal within `ε_dir = 1e-4` (every pairwise dot product, and every deviation of a norm from 1).

Tolerances used below: `ε_dir = 1e-4` for direction cosines; `ε_mm(s) = max(0.01 mm, 0.01·s)` for positions and spacings, where s is the spacing involved.

## 3. From a DICOM series

Input: the instances of one series (single-frame), or the frames of one multi-frame instance. For enhanced multi-frame objects, each frame's Image Position (Patient) and Image Orientation (Patient) come from its Per-frame or Shared Functional Groups (Plane Position Sequence, Plane Orientation Sequence), and the frame is treated as an instance below.

1. **Consistency.** Every instance MUST have the same Rows, Columns and Pixel Spacing, and the same Image Orientation (Patient) within `ε_dir` per component. Otherwise the series is not a volume.
2. **Axes.** Let `r` be the first triplet of Image Orientation (Patient) (the direction of increasing column index) and `c` the second triplet (the direction of increasing row index), each normalised. Let `n = r × c`, normalised.
   - `direction = [r, c, n]`.
   - `dimensions[0] = Columns`, `dimensions[1] = Rows`.
   - `spacing[0] = PixelSpacing[1]` (column spacing), `spacing[1] = PixelSpacing[0]` (row spacing). If Pixel Spacing is absent, both are 1.
3. **Sorting.** For each instance m, compute `d_m = n · IPP_m`, where IPP is Image Position (Patient). Sort the instances by `d_m`, ascending. Instance Number and file order are ignored.
   - Two instances with `|d_a − d_b| < ε_mm(s)`, where s is the mean slice spacing, mean the series holds more than one volume (echoes, phases, repeated acquisitions). It is not a single volume; §7 splits such a series by other attributes before computing each volume's geometry.
4. **Slice axis.** With N sorted instances, `dimensions[2] = N` and `origin = IPP` of the first sorted instance.
   - If N > 1, `spacing[2] = (d_last − d_first) / (N − 1)`. Every consecutive difference `d_{m+1} − d_m` MUST be within `ε_mm(spacing[2])` of `spacing[2]`, and every `IPP_m − IPP_first − (d_m − d_first)·n` MUST have a norm within `ε_mm(spacing[2])`. Otherwise (irregular spacing, gantry tilt) the series is not a volume in v1.
   - If N = 1, `spacing[2]` is Slice Thickness when present and positive, else 1.
5. **Voxel data.** Voxel `[i, j, k]` is the pixel at column i, row j of the k-th sorted instance.

A series that fails a rule MAY still be shown as a 2D stack; voxel and patient selectors and labelmaps are then unavailable for it. The geometry is right-handed by construction (`direction[0] × direction[1] = direction[2]`).

## 4. From NIfTI-1 and NIfTI-2

NIfTI world coordinates are RAS. Let `F = diag(−1, −1, 1)` convert between RAS and LPS.

1. **Affine.** Choose the 4×4 voxel-to-world affine `A`:
   - the sform (`srow_x`, `srow_y`, `srow_z`) if `sform_code > 0`;
   - otherwise the qform (quaternion, `qoffset_*`, `pixdim[1..3]`, `qfac = pixdim[0]`, with 0 read as 1) if `qform_code > 0`;
   - otherwise `diag(pixdim[1], pixdim[2], pixdim[3])` with a zero offset (NIfTI "method 1").
2. **Units.** If `xyzt_units` declares metres or micrometres, scale the affine's linear part and offset to millimetres. Unknown units are read as millimetres.
3. **Geometry.** Let `a_0, a_1, a_2` be the columns of the 3×3 linear part of A and `t` its offset.
   - `dimensions = dim[1..3]` (with `dim[3] = 1` for a 2D image);
   - `spacing[a] = |a_a|`;
   - `direction[a] = F · a_a / |a_a|`;
   - `origin = F · t`.
   The directions MUST be orthonormal within `ε_dir` (no shear). Dimensions beyond the third are outside v1 geometry; §7 splits 4D files into volumes.

The index order of the file is kept: NIfTI geometry is not re-sorted, and it MAY be left-handed.

## 5. From NRRD

Use `space directions` (one column vector per spatial axis, already scaled by the spacing) and `space origin`. If `space` is `right-anterior-superior` (or `RAS`), apply F as for NIfTI; if it is `left-posterior-superior` (or `LPS`), use the vectors as they are. Other spaces are not supported in v1. Spacing, direction and origin follow §4.3.

## 6. Labelmaps (`nifti+gzip`)

A `ygg.segmentation.labelmap@1` body references an encrypted asset holding one labelmap. Its plaintext is:

- a single-file NIfTI-1 image, gzip-compressed (`.nii.gz`);
- datatype `uint8` (2) or `uint16` (512), `scl_slope` 0 or 1 and `scl_inter` 0;
- `dim = [3, I, J, K, 1, 1, 1, 1]`, where `[I, J, K]` are exactly the `dimensions` of the target series' canonical geometry, in the same index order;
- `sform_code = qform_code = 1`, both set to the RAS affine of the canonical geometry (`F` applied to its axes and origin), `pixdim[1..3] = spacing`, and `xyzt_units` millimetres;
- empty `descrip`, `aux_file` and `intent_name`.

Voxel value 0 is background. Each other value present stands for the label given by the body's `segments`.

**Readers** MUST reject a labelmap whose dimensions differ from the target geometry, or whose affine differs from it by more than `ε_mm(spacing)` in origin and spacing or by more than `ε_dir` in direction.

**2D targets** (pixel space) use the geometry `{ dimensions: [W, H, 1], spacing: [1, 1, 1], origin: [0, 0, 0], direction: identity }`, so voxel `[x, y, 0]` is pixel `[x, y]` (`selectors-v1`'s `pixel` space: x the column, y the row, `[0, 0]` the top-left pixel). This is the **pixel grid** of the image:

- the target is an asset (an asset-level labelmap, selector `{ "space": "pixel" }`), and the mask covers one frame of it: frame 0, or the selector's `frame` for a multi-frame asset;
- `W` and `H` are the stored image's width and height in pixels: the DICOM instance's Columns and Rows, the PNG or JPEG file's width and height before its EXIF orientation is applied, or a video's frame width and height (its metadata's `video.width` and `video.height`; since 1.12.0 a video holds one mask per annotated frame, each naming its frame in the selector and in the envelope's `frame`) (viewers turn the camera, never the pixels; `docs/architecture.md` §11);
- the header follows the rules above with that geometry: `pixdim[1..3] = [1, 1, 1]`, and the sform and qform are the RAS affine `diag(−1, −1, 1)` with a zero offset (qfac 1). Pixel spacing in millimetres, when the image has one, is not part of the mask.

Readers MUST reject a 2D mask whose `W` or `H` differ from the image's, or whose `K` is not 1, as they reject a volume mask off its geometry.

## 7. Series with several volumes

Added in a minor release. A series whose instances §3.3 finds at the same position (echoes, phases, diffusion directions), a NIfTI file with a fourth dimension (§4.3), or a 4D NRRD file (below, since contracts 1.26.0) holds several volumes. Each volume follows §3, §4 or §5 on its own.

**Splitting a DICOM series.** The distinguishing attributes are, in this order: Echo Numbers (0018,0086, its first value), Temporal Position Identifier (0020,0100), the diffusion b-value (0018,9087) with the Diffusion Gradient Orientation (0018,9089), and Trigger Time (0018,1060; since contracts 1.26.0), read from each instance's top-level data set. An MR instance without a Diffusion b-value takes its vendor's private one, read before de-identification (since contracts 1.26.0): Siemens (0019,xx0C) of private creator `SIEMENS MR HEADER`, with its gradient direction (0019,xx0E), in the patient's LPS axes like the standard attribute; GE (0043,xx39) of `GEMS_PARM_01`, its first value less 10⁹ when it is at least 10⁹; Philips (2001,xx03) of `Philips Imaging DD 001` (GE and Philips give no direction this way). A series is split only when it is not one volume because of instances at the same position (§3.3):

1. Take the attributes in order, keeping each one whose values differ between the instances (b-value and orientation count as one), until no group of instances with equal kept values has two instances at the same position (§3.3, applied to the group). Trigger Time is taken only when it has as many distinct values as there are instances at the most crowded position (positions within 0.01 mm along the normal of the first instance's orientation): one value per cardiac phase. Phases acquired slice by slice in separate breath holds have trigger times that differ between slices, and such a series is not split by them.
2. If no such set exists, if it makes a single group, or if a group's instances have none of the kept attributes, the series is not split (it is not a volume).
3. Each group is one volume. Volumes are ordered by their kept values, attribute by attribute in the order above: numbers ascending, a missing value first, an orientation by its components in order.

A volume whose instances fail §3 is not a volume; the others still are.

**Splitting a NIfTI file.** With `dim[0] ≥ 4`, every index `t` from 0 to `dim[4]·…·dim[dim[0]] − 1` is a volume: its voxels are the `t`-th block of `dim[1]·dim[2]·dim[3]` voxels in the file, on the geometry of §4 (the same for every volume).

**Splitting an NRRD file** (since contracts 1.26.0). With `dimension: 4`, exactly one axis has `none` in `space directions` (not spatial: a list, a vector, time), and it is the first or the last; the other three follow §5. Every index `t` along it is a volume: along the last axis, the `t`-th block of the spatial axes' voxels; along the first, every voxel's `t`-th value. A 4D NRRD with its non-spatial axis elsewhere, or with more than one, is not read.

**Metadata.** The series' `geometry` (`data/entity-meta-v1`) is the geometry of volume 0, and its `volumes` lists each volume's key: the kept attribute values its instances share (`echoNumber`, `temporalPosition`, `diffusionBValue`, `diffusionDirection`, `triggerTime`, as the DICOM asset structure records them), or the file's index `t` (`index`). The attributes that appear in any key are the kept ones: an instance belongs to the volume whose key is exactly its own values of the kept attributes.

**Annotations and processors.** Voxel and patient selectors and labelmaps on such a series lie on its `geometry`, volume 0's; they name no volume. Volumes of one series share their patient space, so viewers show and edit them on every volume through LPS positions; a processor reads the volume it needs (the SDK's `load_series(series, volume=n)`, volume 0 by default) and writes its results on the series' `geometry`. Hanging protocol cells and the viewer's selector pick the volume shown.

## 8. Tracked shapes on video frames

Added in contracts 1.41.0. A shape on a video frame (a `pixel` selector with `frame` and geometry) MAY name a `track` in its payload (`annotation/payload-v1`): the object it follows through the video. Shapes of one task, on one target, by one author (a reader, a processor or the consensus) that name the same track are that object's **keyframes**; a shape without `track` starts the track named by its own annotation ID, so a later keyframe of it names that ID.

**Where a track is shown.** Take a track's keyframes in frame order. A keyframe whose payload has `outside` (since 1.47.0) says the object is out of view from its frame on: it is never drawn, and its selector and body only keep where the object was last shown. On a frame `f` with no keyframe of the track, let `a` (frame `fa`) be the track's last keyframe before `f` and `b` (frame `fb`) its first after `f`:

- no `a`, or `a` out of view: nothing is shown;
- `b` exists and is not out of view: the object is **interpolated** between them (below), with `a`'s label;
- otherwise (no `b`, or `b` out of view), when the track has at least two keyframes (since 1.47.0): the object is **held** where `a` shows it, with `a`'s label, until `b` or the end of the video. A track of a single keyframe (any shape drawn on one frame) shows on its frame only.

**Interpolation.** At `t = (f − fa) / (fb − fa)` (frame numbers, not times):

- a `Point`, a `Box` (`min` and `max`), an `Ellipse` or an `OrientedBox` (`center` and `axes`), and a `LineString` or `MultiLineString` with the same number of lines and positions: each position `p = pa + t · (pb − pa)`;
- a `Polygon` without holes: vertex by vertex when both outer rings have as many positions; else each ring is resampled to `n = max(len(a), len(b)) − 1` points equally spaced along its perimeter starting at its first vertex, then interpolated point by point and closed;
- anything else (different shape types, polygons with holes, lines of different lengths): nothing is shown.

Nothing is stored for the frames between or after keyframes, and nothing is shown before a track's first keyframe. Clients show the interpolated or held shape only on frames the task annotates (its `frameRate`); a reader who moves or reshapes it there stores a new keyframe of the track, and one who marks it out of view there stores a keyframe with `outside`, on that frame's position of the object. Shared test cases: `vectors/tracks-v1.json` (keyframes, a frame, and what is shown there).
