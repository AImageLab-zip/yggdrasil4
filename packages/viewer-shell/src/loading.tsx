/**
 * What a viewer shows while it loads: a spinner whose on-screen line is a rotating, playful quip
 * in imaging terms (one message each, so both catalogs translate them), while screen readers hear
 * the viewer's plain label once. Pages and dialogs use `Spinner` alone, without quips.
 */
import { Spinner, type SpinnerProps } from "@yggdrasil/ui";
import { useMemo } from "react";
import { defineMessages, useIntl } from "react-intl";

/**
 * Light, clinic-appropriate lines about the machinery only: never about patients, findings or
 * outcomes. Add at the end; the order does not matter (the spinner shuffles them).
 */
export const quipMessages = defineMessages({
  q001: { id: "loading.quip.q001", defaultMessage: "Windowing the Hounsfield units…" },
  q002: { id: "loading.quip.q002", defaultMessage: "Persuading the voxels to line up…" },
  q003: { id: "loading.quip.q003", defaultMessage: "Reslicing in three planes…" },
  q004: { id: "loading.quip.q004", defaultMessage: "Asking the DICOM headers nicely…" },
  q005: { id: "loading.quip.q005", defaultMessage: "Counting the slices twice…" },
  q006: { id: "loading.quip.q006", defaultMessage: "Calibrating the gantry tilt…" },
  q007: { id: "loading.quip.q007", defaultMessage: "Reading the direction cosines…" },
  q008: { id: "loading.quip.q008", defaultMessage: "Sorting the slices by position…" },
  q009: { id: "loading.quip.q009", defaultMessage: "Untangling the transfer syntax…" },
  q010: { id: "loading.quip.q010", defaultMessage: "Polishing the pixel spacing…" },
  q011: { id: "loading.quip.q011", defaultMessage: "Interpolating between the lines…" },
  q012: { id: "loading.quip.q012", defaultMessage: "Warming up the volume renderer…" },
  q013: { id: "loading.quip.q013", defaultMessage: "Fine-tuning the window level…" },
  q014: { id: "loading.quip.q014", defaultMessage: "Spinning up the gantry…" },
  q015: { id: "loading.quip.q015", defaultMessage: "Shimming the magnetic field…" },
  q016: { id: "loading.quip.q016", defaultMessage: "Aligning the proton spins…" },
  q017: { id: "loading.quip.q017", defaultMessage: "Waiting for T1 to relax…" },
  q018: { id: "loading.quip.q018", defaultMessage: "Letting T2 decay gracefully…" },
  q019: { id: "loading.quip.q019", defaultMessage: "Filling k-space row by row…" },
  q020: { id: "loading.quip.q020", defaultMessage: "Applying the Fourier transform with care…" },
  q021: { id: "loading.quip.q021", defaultMessage: "Rephasing the gradients…" },
  q022: { id: "loading.quip.q022", defaultMessage: "Unwrapping the phase…" },
  q023: { id: "loading.quip.q023", defaultMessage: "Back-projecting, with a filter…" },
  q024: { id: "loading.quip.q024", defaultMessage: "Assembling the sinogram…" },
  q025: { id: "loading.quip.q025", defaultMessage: "Reconstructing iteratively, just in case…" },
  q026: { id: "loading.quip.q026", defaultMessage: "Dusting off the detector rows…" },
  q027: { id: "loading.quip.q027", defaultMessage: "Decompressing the JPEG 2000 wavelets…" },
  q028: { id: "loading.quip.q028", defaultMessage: "Unpacking the pixel data…" },
  q029: { id: "loading.quip.q029", defaultMessage: "Checking the bits allocated…" },
  q030: { id: "loading.quip.q030", defaultMessage: "Respecting the rescale slope…" },
  q031: { id: "loading.quip.q031", defaultMessage: "Adding the rescale intercept…" },
  q032: { id: "loading.quip.q032", defaultMessage: "Lining up the UIDs…" },
  q033: { id: "loading.quip.q033", defaultMessage: "Matching series to studies…" },
  q034: { id: "loading.quip.q034", defaultMessage: "Consulting the frame of reference…" },
  q035: { id: "loading.quip.q035", defaultMessage: "Normalising the voxel spacing…" },
  q036: { id: "loading.quip.q036", defaultMessage: "Squaring up the anisotropic voxels…" },
  q037: { id: "loading.quip.q037", defaultMessage: "Interpolating trilinearly…" },
  q038: { id: "loading.quip.q038", defaultMessage: "Casting rays through the volume…" },
  q039: { id: "loading.quip.q039", defaultMessage: "Projecting the maximum intensity…" },
  q040: { id: "loading.quip.q040", defaultMessage: "Finding the minimum intensity, too…" },
  q041: { id: "loading.quip.q041", defaultMessage: "Shading the isosurfaces…" },
  q042: { id: "loading.quip.q042", defaultMessage: "Marching the cubes…" },
  q043: { id: "loading.quip.q043", defaultMessage: "Smoothing the meshes…" },
  q044: { id: "loading.quip.q044", defaultMessage: "Tiling the whole slide…" },
  q045: { id: "loading.quip.q045", defaultMessage: "Descending the pyramid levels…" },
  q046: { id: "loading.quip.q046", defaultMessage: "Focusing the virtual microscope…" },
  q047: { id: "loading.quip.q047", defaultMessage: "Balancing the stain colours…" },
  q048: { id: "loading.quip.q048", defaultMessage: "Stitching the tiles together…" },
  q049: { id: "loading.quip.q049", defaultMessage: "Tracing the waveforms…" },
  q050: { id: "loading.quip.q050", defaultMessage: "Sampling above the Nyquist rate…" },
  q051: { id: "loading.quip.q051", defaultMessage: "Filtering out the baseline wander…" },
  q052: { id: "loading.quip.q052", defaultMessage: "Calibrating the millivolts…" },
  q053: { id: "loading.quip.q053", defaultMessage: "Laying out the leads…" },
  q054: { id: "loading.quip.q054", defaultMessage: "Drawing the grid at 25 mm/s…" },
  q055: { id: "loading.quip.q055", defaultMessage: "Decrypting, one block at a time…" },
  q056: { id: "loading.quip.q056", defaultMessage: "Verifying every byte…" },
  q057: { id: "loading.quip.q057", defaultMessage: "Stacking the slices neatly…" },
  q058: { id: "loading.quip.q058", defaultMessage: "Locating the isocentre…" },
  q059: { id: "loading.quip.q059", defaultMessage: "Measuring the slice thickness…" },
  q060: { id: "loading.quip.q060", defaultMessage: "Minding the slice gap…" },
  q061: { id: "loading.quip.q061", defaultMessage: "Checking the table height…" },
  q062: { id: "loading.quip.q062", defaultMessage: "Setting the field of view…" },
  q063: { id: "loading.quip.q063", defaultMessage: "Choosing a reconstruction kernel…" },
  q064: { id: "loading.quip.q064", defaultMessage: "Sharpening the bone kernel…" },
  q065: { id: "loading.quip.q065", defaultMessage: "Softening the soft-tissue kernel…" },
  q066: { id: "loading.quip.q066", defaultMessage: "Taming the beam hardening…" },
  q067: { id: "loading.quip.q067", defaultMessage: "Shooing away the streak artefacts…" },
  q068: { id: "loading.quip.q068", defaultMessage: "Steering clear of ring artefacts…" },
  q069: { id: "loading.quip.q069", defaultMessage: "Folding back the aliasing…" },
  q070: { id: "loading.quip.q070", defaultMessage: "Saturating just the right frequencies…" },
  q071: { id: "loading.quip.q071", defaultMessage: "Recovering from the inversion…" },
  q072: { id: "loading.quip.q072", defaultMessage: "Diffusing the tensors…" },
  q073: { id: "loading.quip.q073", defaultMessage: "Echoing the spins…" },
  q074: { id: "loading.quip.q074", defaultMessage: "Echo-planar imaging, briskly…" },
  q075: { id: "loading.quip.q075", defaultMessage: "Waiting out the repetition time…" },
  q076: { id: "loading.quip.q076", defaultMessage: "Picking a flip angle…" },
  q077: { id: "loading.quip.q077", defaultMessage: "Adjusting the receiver bandwidth…" },
  q078: { id: "loading.quip.q078", defaultMessage: "Averaging the signal, twice…" },
  q079: { id: "loading.quip.q079", defaultMessage: "Improving the signal-to-noise ratio…" },
  q080: { id: "loading.quip.q080", defaultMessage: "Denoising gently…" },
  q081: { id: "loading.quip.q081", defaultMessage: "Coaxing out the contrast-to-noise…" },
  q082: { id: "loading.quip.q082", defaultMessage: "Choosing a sensible colour map…" },
  q083: { id: "loading.quip.q083", defaultMessage: "Inverting the greyscale, and back…" },
  q084: { id: "loading.quip.q084", defaultMessage: "Applying the VOI LUT…" },
  q085: { id: "loading.quip.q085", defaultMessage: "Looking up the modality LUT…" },
  q086: { id: "loading.quip.q086", defaultMessage: "Interpreting the photometrics…" },
  q087: { id: "loading.quip.q087", defaultMessage: "Converting YBR to RGB…" },
  q088: { id: "loading.quip.q088", defaultMessage: "Sorting out the planar configuration…" },
  q089: { id: "loading.quip.q089", defaultMessage: "Checking which end is big…" },
  q090: { id: "loading.quip.q090", defaultMessage: "Reading all 128 bytes of the preamble…" },
  q091: { id: "loading.quip.q091", defaultMessage: "Saying hello to DICM…" },
  q092: { id: "loading.quip.q092", defaultMessage: "Parsing sequences of sequences…" },
  q093: { id: "loading.quip.q093", defaultMessage: "Respecting the value representations…" },
  q094: { id: "loading.quip.q094", defaultMessage: "Opening the NIfTI header…" },
  q095: { id: "loading.quip.q095", defaultMessage: "Reading the qform and the sform…" },
  q096: { id: "loading.quip.q096", defaultMessage: "Settling RAS versus LPS…" },
  q097: { id: "loading.quip.q097", defaultMessage: "Flipping the axes the right way round…" },
  q098: { id: "loading.quip.q098", defaultMessage: "Building the affine matrix…" },
  q099: { id: "loading.quip.q099", defaultMessage: "Registering the images to each other…" },
  q100: { id: "loading.quip.q100", defaultMessage: "Resampling onto an isotropic grid…" },
  q101: { id: "loading.quip.q101", defaultMessage: "Teaching the voxels some manners…" },
  q102: { id: "loading.quip.q102", defaultMessage: "Collimating the beam…" },
  q103: { id: "loading.quip.q103", defaultMessage: "Spinning the anode…" },
  q104: { id: "loading.quip.q104", defaultMessage: "Warming up the cathode filament…" },
  q105: { id: "loading.quip.q105", defaultMessage: "Picking the kVp…" },
  q106: { id: "loading.quip.q106", defaultMessage: "Setting the mAs…" },
  q107: { id: "loading.quip.q107", defaultMessage: "Sliding in the anti-scatter grid…" },
  q108: { id: "loading.quip.q108", defaultMessage: "Calibrating the flat panel…" },
  q109: { id: "loading.quip.q109", defaultMessage: "Adjusting the depth gain…" },
  q110: { id: "loading.quip.q110", defaultMessage: "Placing the focal zone…" },
  q111: { id: "loading.quip.q111", defaultMessage: "Tuning the transducer frequency…" },
  q112: { id: "loading.quip.q112", defaultMessage: "Counting the coincidences…" },
  q113: { id: "loading.quip.q113", defaultMessage: "Correcting for attenuation…" },
  q114: { id: "loading.quip.q114", defaultMessage: "Reconstructing with OSEM…" },
  q115: { id: "loading.quip.q115", defaultMessage: "Fetching the next tile…" },
  q116: { id: "loading.quip.q116", defaultMessage: "Sharpening the crosshairs…" },
  q117: { id: "loading.quip.q117", defaultMessage: "Ordering the instance numbers…" },
  q118: { id: "loading.quip.q118", defaultMessage: "Checking the acquisition times…" },
  q119: { id: "loading.quip.q119", defaultMessage: "Lining up the cardiac phases…" },
  q120: { id: "loading.quip.q120", defaultMessage: "Rehearsing the cine loop…" },
});

/**
 * For a viewer's root while it loads: every child but the spinner keeps its size (Cornerstone
 * measures its elements) but is not drawn, so the loading indicator is all there is to see: no
 * pane borders, crosshairs or overlays until the first image is ready.
 */
export const LOADING_ONLY = "[&>:not([data-part=spinner])]:invisible";

export type ViewerSpinnerProps = Omit<SpinnerProps, "quips">;

/** A viewer's loading indicator: the spinner with the quips, in the user's language. */
export function ViewerSpinner(props: ViewerSpinnerProps) {
  const intl = useIntl();
  const quips = useMemo(
    () => Object.values(quipMessages).map((message) => intl.formatMessage(message)),
    [intl],
  );
  return <Spinner {...props} quips={quips} />;
}
