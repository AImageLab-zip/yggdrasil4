---
title: Preparing data for upload
description: How to arrange a folder so that the Upload page and the ygg command find the right patients, studies, series and timepoints.
---

The Upload page (and the [`ygg` command](/docs/cli/), which follows the same rules) reads what you pick or drop: single files, a folder, or several folders at once. It groups the files into **patients**, their **studies** and each study's **series**, and shows the result before anything is uploaded. Nothing leaves your computer until you press Upload: you can check each patient, change what the page guessed and leave files out first.

How the files are grouped depends on their format.

## DICOM: any layout

DICOM files say which patient, study and series they belong to (Patient ID, Study and Series Instance UID), so the folder layout does not matter. Pick the folder a scanner or PACS export wrote, as it is: subfolders, files without an extension and a `DICOMDIR` are fine (the `DICOMDIR` itself is left out; the images it lists are read).

- Each series becomes one series, each instance one image of it.
- The series' Modality (0008,0060) picks the project's modality that takes it ([Supported formats](/docs/formats/#modalities)), and its description picks the sequence when the project has sequences (`AX T1 POST` → T1c).
- The Patient ID is the real ID: it is shown to you and written to your mapping file, never uploaded.

## Other formats: one folder per patient

NIfTI, NRRD, PNG, JPEG, HEIC, videos, slides, meshes and signal files name no patient. So:

- **The folder that holds a file is its patient**, and its name is the real patient ID. Put each patient's files directly in a folder named after the patient.
- **Each file is one series** (a NIfTI `.hdr`/`.img` pair, a detached NRRD header with its data, a WFDB record: one series).
- **The file name picks the sequence**: a word of the name that starts with a sequence's ID or name (`P001_t1ce.nii.gz` → T1c, `P001_flair.nii.gz` → FLAIR). Name files after the sequences the project defines.
- Files picked loose, outside any folder, all go to one patient.

```text
dataset/
├── P001/
│   ├── P001_t1.nii.gz
│   ├── P001_t1ce.nii.gz
│   ├── P001_t2.nii.gz
│   └── P001_flair.nii.gz
└── P002/
    ├── P002_t1.nii.gz
    └── …
```

Pick `dataset`: two patients, P001 and P002, one study each, four series each.

Only the last folder counts as the patient: in `dataset/P001/baseline/scan.nii.gz` the patient would be `baseline`. Keep one level of patient folders, or use the layout below for visits. The one exception is a folder named after one of the project's modalities (below): it stands for the modality, and the folder above it is the patient.

### Several modalities of one format

A project may have several modalities that take the same files: panoramic radiographs, cephalograms and intraoral photos are all PNG or JPEG. The path then picks the modality, in this order:

1. **A folder named after a modality**, by its ID or its name (letters and digits only, so `intraoral-photo`, `Intraoral photo` and `INTRAORAL_PHOTO` are the same): `P001/panoramic/scan.png` is a panoramic of patient P001.
2. **A word of the file name** that starts with a word of a modality's ID or name, or a short form of one: `P001_teleradiography.jpg`, `P001_ceph.jpg` and `P001_pano.jpg` find Teleradiography (cephalogram) and Panoramic.
3. **A word of the folder** holding the file, in the same way.

A file whose path names no modality goes to the first one that takes its format, as before. Check the guesses on the page, and change any that are wrong.

```text
dataset/
├── P001/
│   ├── panoramic/P001.png
│   ├── teleradiography/P001.png
│   └── intraoral-photo/
│       ├── frontal.jpg
│       └── left.jpg
└── P002/
    ├── P002_panoramic.png
    ├── P002_teleradiography.png
    └── P002_intraoral_1.jpg
```

Both layouts give two patients, P001 and P002, one study each.

### Several visits (timepoints)

When the project has timepoints, each study of a patient gets one. For formats other than DICOM, a study is a folder: put the visits in parallel folders, each holding the same patient folders.

```text
dataset/
├── baseline/
│   ├── P001/P001_ct.nii.gz
│   └── P002/P002_ct.nii.gz
└── follow-up/
    ├── P001/P001_ct.nii.gz
    └── P002/P002_ct.nii.gz
```

P001 has two studies, `baseline/P001` and `follow-up/P001`. The page gives a patient's studies the project's timepoints in order; check each study's timepoint and change it where it guessed wrong.

### Photos and other 2D images

Each image file is a series of its own. Put one patient's pictures in their folder; on the page, **Merge** joins series of one patient into one (several intraoral photos as one series, for example), and **Split** does the opposite.

## Before you pick the folder

- **Extract archives.** ZIP and other archives are not read: extract them and pick the folder.
- **Convert what is not supported**: MetaImage (`.mha`, `.mhd`) to NIfTI or NRRD, AVI to MP4, NDPI and MIRAX slides to a pyramidal TIFF ([Not supported](/docs/formats/#not-supported)).
- **Only the project's formats are read.** A project takes the formats its modalities list (**Settings** › **Modalities**); other files are left out, each with the reason.
- **Real patient IDs stay on your computer.** Each patient gets a pseudonym (the project's pattern, or one you type, or one from a mapping file you load). The page offers to save the mapping file, `real_id,pseudonym`, on your computer; the server never receives the real IDs.

## On the page

After the scan, each patient is a card with its studies and series. Before uploading you can:

- give or change the pseudonym, and fill the patient's clinical form when the project has one;
- set each study's timepoint, and each series' modality and sequence;
- tick **Name series after their files** to keep each file's name (without its extension) as its series' description, encrypted like the rest, as the command line's `--name-series`: series can then be told apart afterwards, for example a lower and an upper arch scan, which the intraoral scan processors need. Only when the file names identify no one;
- merge or split series, and leave a series out;
- look at the pictures the page flags (text burnt into the pixels), mask what should not be uploaded, or leave the series out. Nothing has to be confirmed: by uploading you state the data is anonymous, and flagged series are uploaded with their flags recorded.

The page says when a study lacks a series the project requires. The page handles large uploads, thousands of patients included: it lists the patients and the review a page at a time, and while uploading it shows a summary (the files and patients left, the time left, a bar per modality and the series that failed) rather than a row per file; the [`ygg` command line](/docs/cli/), which reads folders the same way, suits uploads you script or run on a server.
