"""The export worker's standard formats (``specs/export/native-v1.md`` §11), written as
exporter plugins (:mod:`..plugins`) registered in the SDK's own ``yggdrasil.exporters`` entry
points: DICOM SEG (binary and label map) and SR TID 1500 (:mod:`.dicom`), nnU-Net, MONAI and
BIDS (:mod:`.layouts`), COCO (:mod:`.coco`), a Hugging Face dataset (:mod:`.huggingface`) and
the statistics report (:mod:`.statistics`).
They need the ``formats`` extra (highdicom, numpy, nibabel, pydicom), except Hugging Face.
"""

STANDARD_FORMATS = (
    "dicom-seg",
    "dicom-seg-labelmap",
    "dicom-sr",
    "nnunet",
    "monai",
    "bids",
    "coco",
    "huggingface",
    "statistics-report",
)
"""Every standard format, in the order descriptors list them."""

__all__ = ["STANDARD_FORMATS"]
