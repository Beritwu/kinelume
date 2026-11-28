// FP25-caption-track �?CaptionTrack error taxonomy
// (ACR-FACTORY-FP25-001 section 6 items 3 and 4: fail-closed before storage and
// again at delivery).
//
// Every failure of the caption model or its store is one of these structured
// codes. Validation codes are raised before any byte is written, so an invalid
// document never reaches storage (node document section 11).
export type CaptionTrackErrorCode =
  | "invalid-document"
  | "invalid-language"
  | "invalid-cue"
  | "cue-end-before-start"
  | "negative-frame"
  | "overlapping-cues"
  | "empty-cue-text"
  | "cue-beyond-duration"
  | "markup-injection"
  | "invalid-word-timing"
  | "oversized"
  | "project-not-found"
  | "revision-not-found"
  | "no-caption-track"
  | "not-found"
  | "hash-mismatch"
  | "unsafe"
  | "storage-failure";

/** Raised when the caption model or its store fails closed. */
export class CaptionTrackError extends Error {
  public readonly code: CaptionTrackErrorCode;
  /** A JSON-pointer-ish path to the offending field, or `null` when not field-scoped. */
  public readonly path: string | null;

  public constructor(
    code: CaptionTrackErrorCode,
    message: string,
    path: string | null = null,
  ) {
    super(message);
    this.name = "CaptionTrackError";
    this.code = code;
    this.path = path;
  }
}
