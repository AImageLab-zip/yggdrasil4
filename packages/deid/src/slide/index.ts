// Whole-slide images (WP-88): tiled TIFF pyramids read for viewers, and de-identified for upload.
export { deidentifySlide, type SlideDeid } from "./deid.ts";
export {
  DICOM_SLIDE_SYNTAXES,
  type DicomSlideLevel,
  type DicomTileCodec,
  DicomTileMap,
  dicomFrame,
  dicomFrameIndex,
  dicomSlideStructure,
  type FrameIndex,
  readDicomSlide,
  type SlideFlavor,
} from "./dicom.ts";
export {
  adobeRgb,
  COMPRESSIONS,
  MAX_PLANES,
  readSlide,
  type Slide,
  type SlideImage,
  type TileCodec,
  type TileIndex,
  tileIndex,
  tileStream,
} from "./slide.ts";
export { Tiff, UnsupportedSlide } from "./tiff.ts";
