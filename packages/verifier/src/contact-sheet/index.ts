// @motion/verifier/contact-sheet — N06-05 contact sheet generator (P11 generation side).
//
// Generates an N×M key-frame grid image from N05 rendered artifact + N06-03
// suspect-frame evidence, for NON-GATING VLM/human review. It performs no
// adjudication (13-verifier-evaluation.md §6.3-3; node §8) and applies I-6
// escaping to every dynamic metadata string it emits.
export { CONTACT_SHEET_CAS_REF_PATTERN, CONTACT_SHEET_DEFAULTS } from "./contract.js";
export type {
  CasRef,
  ContactSheetCell,
  ContactSheetFrame,
  ContactSheetFrameLabel,
  ContactSheetFrameSource,
  ContactSheetGridDimensions,
  ContactSheetImage,
  ContactSheetOptions,
  ContactSheetRequest,
  ContactSheetResult,
  MeasurementResultLike,
  RgbaColor,
  SuspectFrameRef,
} from "./contract.js";
export { escapeUntrustedMetadata, escapeUntrustedText } from "./escape.js";
export { planContactSheetCells } from "./plan.js";
export { encodeRgbaPng } from "./png.js";
export { rasterizeContactSheet } from "./rasterize.js";
export type { ContactSheetRaster } from "./rasterize.js";
export { sha256Hex, sha256Ref, utf8Bytes } from "./sha256.js";
export {
  collectSuspectFrameRefs,
  generateContactSheet,
  serializeContactSheetSidecar,
} from "./generate.js";
