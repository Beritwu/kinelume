// FP14-frame-materialization-resolver — the closed evidence-kind set
// (ACR-FACTORY-FP14-001 §6.1; node document FP14 §6 item 1/§9).
//
// These are the inspection-evidence artifact kinds FP13 delivers
// (packages/export-ffmpeg `EvidenceArtifactKind`). FP14 does not invent new
// kinds; it admits the SAME kinds into the evidence CAS class. The kind is
// metadata on an evidence entry (never a physical CAS location — the object
// path is derived from the content hash alone, ACR §6.1), and it is the `view`
// dimension of the frame-index projection unless the caller names another view.
export const EVIDENCE_KINDS = [
  "still",
  "contact-sheet",
  "strip",
  "crop",
  "tracked-crop",
  "bbox-overlay",
  "reading-time",
] as const;

/** One member of {@link EVIDENCE_KINDS}. */
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

/** True when `value` is one of the closed {@link EVIDENCE_KINDS}. */
export function isEvidenceKind(value: unknown): value is EvidenceKind {
  return typeof value === "string" && (EVIDENCE_KINDS as readonly string[]).includes(value);
}
