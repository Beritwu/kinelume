// FP28-asset-schema-media-cas — media ingest / materialization error taxonomy
// (ACR-FACTORY-FP28-001 §6.7; node document §9).
//
// Every failure of the media ingest path and the materializer is one of these
// structured codes, and every failure is fail-closed: a rejected input never
// produces a stored object and never leaves a partial file behind. The five codes
// the ACR fixes are INGEST_TOO_LARGE, INGEST_MIME_MISMATCH, INGEST_DECODE_LIMIT,
// INGEST_PATH_DENIED and INGEST_HASH_MISMATCH; the remaining codes classify the
// adjacent quota, source, kind and materializer failures without inventing a
// second, parallel taxonomy.
export type MediaAssetErrorCode =
  // Ingest (ACR-FACTORY-FP28-001 §6.7, the fixed five):
  | "INGEST_TOO_LARGE"
  | "INGEST_MIME_MISMATCH"
  | "INGEST_DECODE_LIMIT"
  | "INGEST_PATH_DENIED"
  | "INGEST_HASH_MISMATCH"
  // Ingest (adjacent classification):
  | "INGEST_QUOTA"
  | "INGEST_SOURCE_MISSING"
  | "INGEST_UNKNOWN_KIND"
  | "INGEST_INVALID_INPUT"
  | "INGEST_PROJECT_NOT_FOUND"
  | "INGEST_STORAGE_FAILURE"
  // Materializer:
  | "MATERIALIZE_NOT_ADMITTED"
  | "MATERIALIZE_PATH_DENIED"
  | "MATERIALIZE_HASH_MISMATCH"
  | "MATERIALIZE_STORAGE_FAILURE";

/** Raised when media ingest or materialization fails closed. */
export class MediaAssetError extends Error {
  public readonly code: MediaAssetErrorCode;

  public constructor(code: MediaAssetErrorCode, message: string) {
    super(message);
    this.name = "MediaAssetError";
    this.code = code;
  }
}
