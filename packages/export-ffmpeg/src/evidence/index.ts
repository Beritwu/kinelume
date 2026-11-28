// @motion/export-ffmpeg/evidence — FP13 inspection-evidence media layer.
//
// The kinocut frame-extraction call point (I-13), the in-process decode of
// kinocut's PNG output, and the evidence-set orchestration that feeds the pure
// verifier generators. See ACR-FACTORY-FP13-001 §6 and node §6/§9.
export { decodePng, type DecodedRgba } from "./png.js";
export {
  DEFAULT_EVIDENCE_OUTPUT_BYTES,
  DEFAULT_FRAME_EXTRACTION_TIMEOUT_MS,
  extractFrames,
  type ExtractedArtifactFacts,
  type ExtractedFrame,
  type ExtractFramesOptions,
  type ExtractFramesRequest,
  type ExtractFramesResult,
} from "./frame-extraction.js";
export {
  generateInspectionEvidence,
  type EvidenceArtifactKind,
  type InspectionEvidenceArtifact,
  type InspectionEvidenceOptions,
  type InspectionEvidenceRequest,
  type InspectionEvidenceResult,
} from "./evidence-set.js";
