// Whole-slide images (WP-88): tiled TIFF pyramids read for viewers, and de-identified for upload.
export { deidentifySlide, type SlideDeid } from "./deid.ts";
export {
  COMPRESSIONS,
  readSlide,
  type Slide,
  type SlideImage,
  type TileCodec,
  type TileIndex,
  tileIndex,
  tileStream,
} from "./slide.ts";
export { Tiff, UnsupportedSlide } from "./tiff.ts";
