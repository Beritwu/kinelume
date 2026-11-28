// FP23-audio-document-model — AudioDocument error taxonomy
// (ACR-FACTORY-FP23-001 section 6 item 4: fail-closed before storage).
//
// Every failure of the audio model or its store is one of these structured
// codes. Validation codes are raised before any byte is written, so an invalid
// document never reaches storage (node document section 11: "invalid documents
// never reach storage").
export type AudioDocumentErrorCode =
  | "invalid-document"
  | "unknown-track-kind"
  | "invalid-duration"
  | "overlapping-clips"
  | "unknown-asset-ref"
  | "expression-string"
  | "duplicate-track-id"
  | "oversized"
  | "project-not-found"
  | "revision-not-found"
  | "no-audio-document"
  | "not-found"
  | "hash-mismatch"
  | "unsafe"
  | "storage-failure";

/** Raised when the audio document model or its store fails closed. */
export class AudioDocumentError extends Error {
  public readonly code: AudioDocumentErrorCode;
  /** A JSON-pointer-ish path to the offending field, or `null` when not field-scoped. */
  public readonly path: string | null;

  public constructor(code: AudioDocumentErrorCode, message: string, path: string | null = null) {
    super(message);
    this.name = "AudioDocumentError";
    this.code = code;
    this.path = path;
  }
}
