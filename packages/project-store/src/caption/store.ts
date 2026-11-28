// FP25-caption-track �?the CaptionTrack CAS store, the sidecar writer and the
// per-revision reference (ACR-FACTORY-FP25-001 section 6 items 2 and 4).
//
//   putCaptionTrack(projectId, doc)      -> CAS ref   (validate, then one write)
//   putCaptionSidecar(projectId, bytes)  -> CAS ref   (write the serialized bytes)
//   getCaptionTrack(projectId, revision)              (resolve the revision's ref)
//
// Bytes are written through the project's ONE shared byte writer, the FP02 CAS
// byte store (`createCasByteStore`), so exactly one canonical physical object
// exists per content hash (AI-10, AI-11). This node defines no second byte
// writer and no new CAS category (ACR §6 item 2). The CaptionTrack and its
// sidecar are registered in `cas_assets` so a provenance edge can reference them
// (an `asset` endpoint must reference a known CAS asset �?provenance.ts).
//
// The document is referenced from the Project revision by the nullable
// `project_revisions.caption_track_ref` column (migration 016; ACR §8 "one
// nullable column on the revision row"). Because `insertRevision` folds that ref
// into the revision content address, a caption edit yields a NEW revision, and
// an AI-16 rollback (a `project_heads` pointer move) restores the earlier track.
import type { ProjectStoreConnection } from "../connection.js";
import { CasByteStoreError, createCasByteStore, isCasHash } from "../cas/index.js";
import { computeCanonicalCasPath } from "../cas/paths.js";
import { CaptionTrackError } from "./errors.js";
import {
  assertCaptionTrack,
  canonicalizeCaptionTrack,
  type CaptionTrack,
} from "./model.js";

/** Default I-4 byte ceiling for one CaptionTrack (frame-domain metadata only). */
export const MAX_CAPTION_TRACK_BYTES = 4 * 1024 * 1024;

/** I-4 byte ceiling for one serialized sidecar. */
export const MAX_CAPTION_SIDECAR_BYTES = 4 * 1024 * 1024;

/** The `cas_assets.kind` recorded for the caption track document bytes. */
export const CAPTION_TRACK_ASSET_KIND = "caption-track";
/** The `cas_assets.kind` recorded for the delivered sidecar bytes. */
export const CAPTION_SIDECAR_ASSET_KIND = "caption-sidecar";

/** Input of {@link putCaptionTrack}. */
export interface PutCaptionTrackInput {
  readonly projectId: string;
  /** The document to validate and store; unknown to the validator until checked. */
  readonly document: unknown;
}

export interface PutCaptionTrackOptions {
  /** I-4 byte ceiling; defaults to {@link MAX_CAPTION_TRACK_BYTES}, injectable for tests. */
  readonly maxDocumentBytes?: number;
  /** The delivered duration in frames; when given, cues beyond it are refused. */
  readonly durationInFrames?: number;
}

/** Result of a successful track admission. */
export interface CaptionTrackAdmission {
  readonly ref: string;
  readonly projectId: string;
  readonly sizeBytes: number;
  readonly document: CaptionTrack;
}

/** Input of {@link putCaptionSidecar}. */
export interface PutCaptionSidecarInput {
  readonly projectId: string;
  /** The serialized sidecar bytes (UTF-8). */
  readonly bytes: Uint8Array;
}

/** Result of a successful sidecar admission. */
export interface CaptionSidecarAdmission {
  readonly ref: string;
  readonly projectId: string;
  readonly sizeBytes: number;
}

/** Request of {@link getCaptionTrack}. */
export interface GetCaptionTrackRequest {
  readonly projectId: string;
  readonly revisionId: string;
}

/** A resolved CaptionTrack for one project revision. */
export interface ResolvedCaptionTrack {
  readonly ref: string;
  readonly projectId: string;
  readonly revisionId: string;
  readonly document: CaptionTrack;
}

function assertNonEmpty(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) {
    throw new CaptionTrackError(
      "invalid-document",
      `${field} must be a non-empty string, got ${JSON.stringify(value)}.`,
    );
  }
}

function projectExists(connection: ProjectStoreConnection, projectId: string): boolean {
  return connection.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId) !== undefined;
}

/** Maps a CAS byte-store failure onto the caption error taxonomy. */
function mapByteStoreError(error: unknown): CaptionTrackError | null {
  if (!(error instanceof CasByteStoreError)) {
    return null;
  }
  switch (error.code) {
    case "invalid-hash":
    case "not-found":
      return new CaptionTrackError("not-found", error.message);
    case "hash-mismatch":
      return new CaptionTrackError("hash-mismatch", error.message);
    case "unsafe":
      return new CaptionTrackError("unsafe", error.message);
  }
}

/** Registers a content hash in `cas_assets` so a provenance edge can name it. */
function registerAsset(
  connection: ProjectStoreConnection,
  ref: string,
  kind: string,
): void {
  connection.db
    .prepare(
      "INSERT OR IGNORE INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) " +
        "VALUES (?, ?, ?, ?)",
    )
    .run(ref, kind, computeCanonicalCasPath(ref), new Date().toISOString());
}

/**
 * Validates `document`, canonicalizes it and writes the canonical bytes as one
 * CAS object through the shared byte writer, returning the content address. An
 * invalid document is rejected before any byte is written.
 */
export function putCaptionTrack(
  connection: ProjectStoreConnection,
  casRoot: string,
  input: PutCaptionTrackInput,
  options: PutCaptionTrackOptions = {},
): CaptionTrackAdmission {
  assertNonEmpty(input.projectId, "projectId");
  if (!projectExists(connection, input.projectId)) {
    throw new CaptionTrackError(
      "project-not-found",
      `no project with id ${JSON.stringify(input.projectId)} exists; refusing to store a ` +
        "CaptionTrack for a project that does not exist.",
    );
  }

  // Fail-closed validation before any byte is written (section 11).
  assertCaptionTrack(
    input.document,
    options.durationInFrames !== undefined
      ? { durationInFrames: options.durationInFrames }
      : {},
  );

  const maxDocumentBytes = options.maxDocumentBytes ?? MAX_CAPTION_TRACK_BYTES;
  if (!Number.isSafeInteger(maxDocumentBytes) || maxDocumentBytes <= 0) {
    throw new TypeError(
      `maxDocumentBytes must be a positive safe integer, got ${JSON.stringify(options.maxDocumentBytes)}.`,
    );
  }

  const canonical = canonicalizeCaptionTrack(input.document);
  const bytes = new TextEncoder().encode(canonical);
  if (bytes.byteLength > maxDocumentBytes) {
    throw new CaptionTrackError(
      "oversized",
      `CaptionTrack is ${bytes.byteLength} bytes, over the ceiling ${maxDocumentBytes} (I-4).`,
    );
  }

  const byteStore = createCasByteStore(connection, casRoot);
  let record;
  try {
    record = byteStore.putObject(bytes);
  } catch (error) {
    const mapped = mapByteStoreError(error);
    if (mapped !== null) {
      throw mapped;
    }
    throw new CaptionTrackError(
      "storage-failure",
      `failed to store the CaptionTrack: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  registerAsset(connection, record.contentHash, CAPTION_TRACK_ASSET_KIND);

  return {
    ref: record.contentHash,
    projectId: input.projectId,
    sizeBytes: record.sizeBytes,
    document: input.document,
  };
}

/**
 * Writes the serialized sidecar bytes as one CAS object through the shared byte
 * writer and registers it as a known asset, returning the content address. Used
 * by the export orchestration to publish the sidecar atomically with the
 * delivery (AI-13).
 */
export function putCaptionSidecar(
  connection: ProjectStoreConnection,
  casRoot: string,
  input: PutCaptionSidecarInput,
): CaptionSidecarAdmission {
  assertNonEmpty(input.projectId, "projectId");
  if (!(input.bytes instanceof Uint8Array)) {
    throw new TypeError("putCaptionSidecar expects the serialized sidecar bytes as a Uint8Array.");
  }
  if (!projectExists(connection, input.projectId)) {
    throw new CaptionTrackError(
      "project-not-found",
      `no project with id ${JSON.stringify(input.projectId)} exists; refusing to store a sidecar.`,
    );
  }
  if (input.bytes.byteLength > MAX_CAPTION_SIDECAR_BYTES) {
    throw new CaptionTrackError(
      "oversized",
      `Caption sidecar is ${input.bytes.byteLength} bytes, over the ceiling ` +
        `${MAX_CAPTION_SIDECAR_BYTES} (I-4).`,
    );
  }

  const byteStore = createCasByteStore(connection, casRoot);
  let record;
  try {
    record = byteStore.putObject(input.bytes);
  } catch (error) {
    const mapped = mapByteStoreError(error);
    if (mapped !== null) {
      throw mapped;
    }
    throw new CaptionTrackError(
      "storage-failure",
      `failed to store the caption sidecar: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  registerAsset(connection, record.contentHash, CAPTION_SIDECAR_ASSET_KIND);
  return { ref: record.contentHash, projectId: input.projectId, sizeBytes: record.sizeBytes };
}

/**
 * Returns the CAS ref referenced by `revisionId` of `projectId`, or `null` when
 * that revision exists but carries no CaptionTrack. Throws `revision-not-found`
 * when the revision does not exist or belongs to another project.
 */
export function getCaptionTrackRef(
  connection: ProjectStoreConnection,
  projectId: string,
  revisionId: string,
): string | null {
  const row = connection.db
    .prepare("SELECT project_id, caption_track_ref FROM project_revisions WHERE revision_id = ?")
    .get(revisionId) as unknown as
    | { readonly project_id: string; readonly caption_track_ref: string | null }
    | undefined;
  if (row === undefined || row.project_id !== projectId) {
    throw new CaptionTrackError(
      "revision-not-found",
      `revision ${JSON.stringify(revisionId)} of project ${JSON.stringify(projectId)} does not exist.`,
    );
  }
  return row.caption_track_ref;
}

/**
 * Resolves the CaptionTrack referenced by `revisionId`: reads the revision's ref,
 * re-reads and re-hashes the bytes through the shared byte store (tamper
 * detected), re-validates the parsed document and returns it. Fails closed with
 * `no-caption-track` when the revision references none.
 */
export function getCaptionTrack(
  connection: ProjectStoreConnection,
  casRoot: string,
  request: GetCaptionTrackRequest,
): ResolvedCaptionTrack {
  assertNonEmpty(request.projectId, "projectId");
  assertNonEmpty(request.revisionId, "revisionId");

  const ref = getCaptionTrackRef(connection, request.projectId, request.revisionId);
  if (ref === null) {
    throw new CaptionTrackError(
      "no-caption-track",
      `revision ${JSON.stringify(request.revisionId)} of project ` +
        `${JSON.stringify(request.projectId)} references no CaptionTrack.`,
    );
  }
  if (!isCasHash(ref)) {
    throw new CaptionTrackError("invalid-document", `caption_track_ref ${JSON.stringify(ref)} is not a CAS handle.`);
  }

  const byteStore = createCasByteStore(connection, casRoot);
  let bytes: Uint8Array;
  try {
    bytes = byteStore.readObject(ref);
  } catch (error) {
    const mapped = mapByteStoreError(error);
    if (mapped !== null) {
      throw mapped;
    }
    throw new CaptionTrackError(
      "storage-failure",
      `failed to read the CaptionTrack ${ref}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    throw new CaptionTrackError(
      "invalid-document",
      `stored CaptionTrack ${ref} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  assertCaptionTrack(parsed);

  return { ref, projectId: request.projectId, revisionId: request.revisionId, document: parsed };
}
