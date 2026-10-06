"""Series as numpy arrays on their canonical geometry (specs/geometry/volume-v1.md).

Needs the ``volumes`` extra (``pip install 'yggdrasil-processor[volumes]'``): numpy, nibabel and
pydicom. :func:`load_series` reads a decrypted NIfTI series (§4, the file's index order) or a
single-frame DICOM series (§3, instances sorted along the slice normal) into an ``[i, j, k]``
array; :func:`labelmap_bytes` writes a mask on that geometry as a labelmap asset (§6);
:func:`to_nifti` and :func:`read_aligned` hand volumes to tools that read and write NIfTI files.
"""

from __future__ import annotations

from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import Any

import nibabel
import numpy as np
import numpy.typing as npt

from .job import Entity
from .labelmap import Geometry, write_labelmap

nib: Any = nibabel
"""nibabel, whose calls are partly untyped."""

__all__ = [
    "Volume",
    "VolumeError",
    "aligned",
    "labelmap_bytes",
    "load_series",
    "read_aligned",
    "to_nifti",
]


class VolumeError(ValueError):
    """The series is not a volume this module reads, or a file is not on its geometry."""


@dataclass(frozen=True)
class Volume:
    data: npt.NDArray[Any]
    """Voxel values indexed ``[i, j, k]``: rescaled values for DICOM, scaled values for NIfTI."""
    geometry: Geometry


def _affine_geometry(dimensions: tuple[int, ...], affine: npt.NDArray[Any]) -> Geometry:
    """The geometry of a voxel-to-RAS affine (§4.3)."""
    flip = np.array([-1.0, -1.0, 1.0])
    columns = [np.asarray(affine[:3, a], dtype=float) for a in range(3)]
    spacing = [float(np.linalg.norm(c)) for c in columns]
    direction = [
        tuple(float(v) for v in flip * c / s) for c, s in zip(columns, spacing, strict=True)
    ]
    origin = tuple(float(v) for v in flip * np.asarray(affine[:3, 3], dtype=float))
    return Geometry(
        (int(dimensions[0]), int(dimensions[1]), int(dimensions[2])),
        (spacing[0], spacing[1], spacing[2]),
        (origin[0], origin[1], origin[2]),
        (
            (direction[0][0], direction[0][1], direction[0][2]),
            (direction[1][0], direction[1][1], direction[1][2]),
            (direction[2][0], direction[2][1], direction[2][2]),
        ),
    )


def _three_d(data: npt.NDArray[Any]) -> npt.NDArray[Any]:
    if data.ndim == 2:
        return data[:, :, np.newaxis]
    if data.ndim > 3 and all(n == 1 for n in data.shape[3:]):
        return data.reshape(data.shape[:3])
    if data.ndim != 3:
        raise VolumeError(f"a {data.ndim}D image is not one volume")
    return data


def _volume_shape(shape: tuple[int, ...]) -> tuple[int, int, int]:
    """The three dimensions of a header's shape: 2D images get one slice, extra axes must be 1."""
    if len(shape) == 2:
        return (shape[0], shape[1], 1)
    if len(shape) < 2 or any(n != 1 for n in shape[3:]):
        raise VolumeError(f"a {len(shape)}D image is not one volume")
    return (shape[0], shape[1], shape[2])


def aligned(image: Any, geometry: Geometry) -> npt.NDArray[Any]:
    """The voxels of a nibabel image that lies on ``geometry`` (within §6's tolerances), as
    tools that keep the input's space write them (TotalSegmentator, nnU-Net). The header's shape
    and affine are checked before any voxel is read, so a file declaring more voxels than the
    geometry is never inflated (review finding L4)."""
    shape = _volume_shape(tuple(int(n) for n in image.shape))
    found = _affine_geometry(shape, np.asarray(image.affine))
    if not geometry.same_as(found):
        raise VolumeError("the image does not lie on the series' geometry")
    return _three_d(np.asanyarray(image.dataobj))


def read_aligned(path: Path, geometry: Geometry) -> npt.NDArray[Any]:
    """:func:`aligned` for a NIfTI file."""
    try:
        return aligned(nib.load(str(path)), geometry)
    except VolumeError:
        raise VolumeError(f"{path.name} does not lie on the series' geometry") from None


def _nifti_series(series: Entity, geometry: Geometry) -> Volume:
    files = [a for a in series.assets if a.format == "nifti"]
    if len(files) != 1:
        raise VolumeError(f"series {series.id} has {len(files)} NIfTI files, not one")
    return Volume(read_aligned(files[0].path, geometry), geometry)


def _dicom_series(series: Entity, geometry: Geometry) -> Volume:
    import pydicom  # only DICOM series need it

    normal = np.array(geometry.direction[2])
    columns, rows, _ = geometry.dimensions
    slices: list[tuple[float, npt.NDArray[Any]]] = []
    for asset in series.assets:
        if asset.format != "dicom":
            continue
        # From memory: a file object's read() allocates the length an element claims before
        # finding the file shorter (review finding L4); a BytesIO returns what there is.
        try:
            dataset: Any = pydicom.dcmread(BytesIO(asset.path.read_bytes()))
        except Exception as error:
            raise VolumeError(f"{asset.id} is not a readable DICOM file: {error}") from None
        if int(getattr(dataset, "NumberOfFrames", 1) or 1) > 1:
            raise VolumeError("multi-frame DICOM series are not read yet")
        # The frame's size before decoding it: decoders allocate what Rows and Columns say.
        if (
            int(getattr(dataset, "Rows", 0) or 0) != rows
            or int(getattr(dataset, "Columns", 0) or 0) != columns
            or int(getattr(dataset, "SamplesPerPixel", 1) or 1) != 1
            or int(getattr(dataset, "BitsAllocated", 0) or 0) not in (1, 8, 16, 32, 64)
        ):
            raise VolumeError(f"{asset.id}'s frame is not a slice of the series' geometry")
        try:
            position = np.array([float(v) for v in dataset.ImagePositionPatient])
            pixels = np.asarray(dataset.pixel_array).astype(np.float32)
        except Exception as error:  # decoders raise many types on bad frames
            raise VolumeError(f"{asset.id}'s frame cannot be read: {error}") from None
        slope = float(getattr(dataset, "RescaleSlope", 1) or 1)
        intercept = float(getattr(dataset, "RescaleIntercept", 0) or 0)
        # pixel_array is [row, column]; voxel [i, j] is column i, row j (§3.5).
        slices.append((float(normal @ position), (pixels * slope + intercept).T))
    if not slices:
        raise VolumeError(f"series {series.id} has no DICOM instances")
    slices.sort(key=lambda item: item[0])
    data = np.stack([pixels for _, pixels in slices], axis=-1)
    if tuple(data.shape) != geometry.dimensions:
        raise VolumeError(f"the instances make {data.shape}, not the geometry's dimensions")
    return Volume(data, geometry)


def load_series(series: Entity) -> Volume:
    """A volume series as an ``[i, j, k]`` array on its canonical geometry (from its metadata)."""
    if series.kind != "series":
        raise VolumeError("only a series is a volume")
    geometry = series.geometry
    if geometry is None:
        raise VolumeError(f"series {series.id} has no volume geometry")
    formats = {a.format for a in series.assets}
    if "nifti" in formats:
        return _nifti_series(series, geometry)
    if "dicom" in formats:
        return _dicom_series(series, geometry)
    raise VolumeError(f"series {series.id} holds {sorted(map(str, formats))}, not NIfTI or DICOM")


def to_nifti(volume: Volume, path: Path) -> Path:
    """Writes the volume as a NIfTI file with the geometry's RAS affine, for NIfTI tools."""
    affine = np.array(volume.geometry.ras_affine())
    image = nib.Nifti1Image(volume.data, affine)
    image.set_sform(affine, code=1)
    image.set_qform(affine, code=1)
    image.header.set_xyzt_units("mm")
    nib.save(image, str(path))
    return path


def labelmap_bytes(geometry: Geometry, mask: npt.NDArray[Any]) -> bytes:
    """A mask ``[i, j, k]`` of label values as the plaintext of a labelmap asset (§6)."""
    if tuple(mask.shape) != geometry.dimensions:
        raise VolumeError(f"the mask is {mask.shape}, the geometry {geometry.dimensions}")
    values = np.asarray(mask)
    if values.size and (values.min() < 0 or values.max() > 65535):
        raise VolumeError("label values are 0 to 65535")
    wide = bool(values.size) and int(values.max()) > 255
    dtype = np.dtype("<u2") if wide else np.dtype("u1")
    voxels = values.astype(dtype).tobytes(order="F")
    return write_labelmap(geometry, voxels, "uint16" if wide else "uint8")
