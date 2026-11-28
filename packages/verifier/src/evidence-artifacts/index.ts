// @motion/verifier/evidence-artifacts — FP13 pure inspection-evidence generators.
//
// The review-artifact composition half of FP13 (strip/crop/tracked crop/bbox
// overlay/reading-time), beside the existing N06-05 contact-sheet generator it
// also feeds. Pure RGBA composition only: no I/O, no media decode, no process
// (I-13). See ACR-FACTORY-FP13-001 §6 items 2/3/5 and node §6/§9/§10.
export {
  BBOX_DEFAULTS,
  READING_TIME_DEFAULTS,
  STRIP_DEFAULTS,
  type BboxOverlayOptions,
  type HostLayoutBoxMetadata,
  type PixelBox,
  type ReadingTimeLayoutBox,
  type ReadingTimeOptions,
  type ReadingTimeReport,
  type ReadingTimeSegment,
  type RgbaImage,
  type StripDirection,
  type StripOptions,
} from "./contract.js";
export { composeStrip, composeTrackedCrop, cropImage, overlayBbox } from "./compose.js";
export { countWords, deriveReadingTime, exportReadingTimeLayoutBoxes } from "./reading-time.js";
