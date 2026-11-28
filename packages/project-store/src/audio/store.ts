// FP23-audio-document-model — the AudioDocument CAS store and revision reference
// (ACR-FACTORY-FP23-001 section 6 items 2 and 6; node document sections 6 and 9).
//
//   putAudioDocument(projectId, doc)  -> CAS ref   (validate, then one byte write)
//   getAudioDocument(projectId, revision)          (resolve the ref on that revision)
//
// Bytes are written through the project's ONE shared byte writer, the FP02 CAS
// byte store (`createCasByteStore`, `../cas/byte-store.ts`), so exactly one
// canonical physical object exists per content hash (AI-10, AI-11). This node
// defines no second byte writer; it reuses the shared one verbatim.
//
// The document is referenced from the Project revision by the nullable
// `project_revisions.audio_document_ref` column (migration 013; ACR section 8
// "a nullable column on the revision row"). Because `insertRevision` folds that
// ref into the revision content address, an audio edit yields a NEW revision, and
// an AI-16 rollback (a `project_heads` pointer move) restores the earlier
// document: `getAudioDocument(projectId, revision)` reads the ref of the named
// revision, never of the current head.
import type { ProjectStoreConnection } from "../connection.js";
import { CasByteStoreError, createCasByteStore } from "../cas/byte-store.js";
import { computeCanonicalCasPath } from "../cas/paths.js";
import { AudioDocumentError } from "./errors.js";
import { assertAudioDocument, canonicalizeAudioDocument, type AudioDocument } from "./model.js";

/** Default I-4 byte ceiling for one AudioDocument (frame-domain metadata only). */
export const MAX_AUDIO_DOCUMENT_BYTES = 4 * 1024 * 1024;

/** The `cas_assets.kind` recorded for the AudioDocument document bytes. */
export const AUDIO_DOCUMENT_ASSET_KIND = "audio-document";

/**
 * Registers a content hash in `cas_assets` so a provenance edge can name it.
 *
 * The FP24 audio lineage writer records the derived AudioDocument as an `asset`
 * endpoint (`asset -> final_artifact`), and that endpoint must reference a known
 * asset (FP25's caption writer registers its documents the same way). Mirrors
 * `registerAsset` in `../caption/store.ts`.
 */
function registerAudioAsset(connection: ProjectStoreConnection, ref: string, kind: string): void {
  connection.db
    .prepare(
      "INSERT OR IGNORE INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) " +
        "VALUES (?, ?, ?, ?)",
    )
    .run(ref, kind, computeCanonicalCasPath(ref), new Date().toISOString());
}

/** Store generated PCM bytes as an addressable endpoint for the edit's data lineage. */
export function putEditedWave(
  connection: ProjectStoreConnection,
  casRoot: string,
  wave: Uint8Array,
) {
  const record = createCasByteStore(connection, casRoot).putObject(wave);
  registerAudioAsset(connection, record.contentHash, "audio");
  return record;
}

/** Input of {@link putAudioDocument}. */
export interface PutAudioDocumentInput {
  readonly projectId: string;
  /** The document to validate and store; unknown to the validator until checked. */
  readonly document: unknown;
}

export interface PutAudioDocumentOptions {
  /** I-4 byte ceiling; defaults to {@link MAX_AUDIO_DOCUMENT_BYTES}, injectable for tests. */
  readonly maxDocumentBytes?: number;
}

/** Result of a successful admission. */
export interface AudioDocumentAdmission {
  /** The `sha256:<64 hex>` content address of the canonical document bytes. */
  readonly ref: string;
  readonly projectId: string;
  readonly sizeBytes: number;
  readonly document: AudioDocument;
}

/** Request of {@link getAudioDocument}. */
export interface GetAudioDocumentRequest {
  readonly projectId: string;
  readonly revisionId: string;
}

/** A resolved AudioDocument for one project revision. */
export interface ResolvedAudioDocument {
  readonly ref: string;
  readonly projectId: string;
  readonly revisionId: string;
  readonly document: AudioDocument;
}

function assertNonEmpty(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) {
    throw new AudioDocumentError(
      "invalid-document",
      `${field} must be a non-empty string, got ${JSON.stringify(value)}.`,
    );
  }
}

function projectExists(connection: ProjectStoreConnection, projectId: string): boolean {
  return connection.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId) !== undefined;
}

/** Maps a CAS byte-store failure onto the audio error taxonomy. */
function mapByteStoreError(error: unknown): AudioDocumentError | null {
  if (!(error instanceof CasByteStoreError)) {
    return null;
  }
  switch (error.code) {
    case "invalid-hash":
      return new AudioDocumentError("not-found", error.message);
    case "not-found":
      return new AudioDocumentError("not-found", error.message);
    case "hash-mismatch":
      return new AudioDocumentError("hash-mismatch", error.message);
    case "unsafe":
      return new AudioDocumentError("unsafe", error.message);
  }
}

/**
 * Validates `document`, canonicalizes it and writes the canonical bytes as one
 * CAS object through the shared byte writer, returning the content address. An
 * invalid document is rejected before any byte is written, so it never reaches
 * storage.
 */
export function putAudioDocument(
  connection: ProjectStoreConnection,
  casRoot: string,
  input: PutAudioDocumentInput,
  options: PutAudioDocumentOptions = {},
): AudioDocumentAdmission {
  assertNonEmpty(input.projectId, "projectId");
  if (!projectExists(connection, input.projectId)) {
    throw new AudioDocumentError(
      "project-not-found",
      `no project with id ${JSON.stringify(input.projectId)} exists; refusing to store an ` +
        "AudioDocument for a project that does not exist.",
    );
  }

  // Fail-closed validation before any byte is written (section 11).
  assertAudioDocument(input.document);

  const maxDocumentBytes = options.maxDocumentBytes ?? MAX_AUDIO_DOCUMENT_BYTES;
  if (!Number.isSafeInteger(maxDocumentBytes) || maxDocumentBytes <= 0) {
    throw new TypeError(
      `maxDocumentBytes must be a positive safe integer, got ${JSON.stringify(options.maxDocumentBytes)}.`,
    );
  }

  const canonical = canonicalizeAudioDocument(input.document);
  const bytes = new TextEncoder().encode(canonical);
  if (bytes.byteLength > maxDocumentBytes) {
    throw new AudioDocumentError(
      "oversized",
      `AudioDocument is ${bytes.byteLength} bytes, over the ceiling ${maxDocumentBytes} (I-4).`,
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
    throw new AudioDocumentError(
      "storage-failure",
      `failed to store the AudioDocument: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  registerAudioAsset(connection, record.contentHash, AUDIO_DOCUMENT_ASSET_KIND);

  return {
    ref: record.contentHash,
    projectId: input.projectId,
    sizeBytes: record.sizeBytes,
    document: input.document,
  };
}

/**
 * Returns the CAS ref referenced by `revisionId` of `projectId`, or `null` when
 * that revision exists but carries no AudioDocument. Throws `revision-not-found`
 * when the revision does not exist or belongs to another project.
 */
export function getAudioDocumentRef(
  connection: ProjectStoreConnection,
  projectId: string,
  revisionId: string,
): string | null {
  const row = connection.db
    .prepare("SELECT project_id, audio_document_ref FROM project_revisions WHERE revision_id = ?")
    .get(revisionId) as unknown as
    { readonly project_id: string; readonly audio_document_ref: string | null } | undefined;
  if (row === undefined || row.project_id !== projectId) {
    throw new AudioDocumentError(
      "revision-not-found",
      `revision ${JSON.stringify(revisionId)} of project ${JSON.stringify(projectId)} does not exist.`,
    );
  }
  return row.audio_document_ref;
}

/**
 * Resolves the AudioDocument referenced by `revisionId`: reads the revision's
 * ref, re-reads and re-hashes the bytes through the shared byte store (tamper
 * detected), re-validates the parsed document and returns it. Fails closed with
 * `no-audio-document` when the revision references none.
 */
export function getAudioDocument(
  connection: ProjectStoreConnection,
  casRoot: string,
  request: GetAudioDocumentRequest,
): ResolvedAudioDocument {
  assertNonEmpty(request.projectId, "projectId");
  assertNonEmpty(request.revisionId, "revisionId");

  const ref = getAudioDocumentRef(connection, request.projectId, request.revisionId);
  if (ref === null) {
    throw new AudioDocumentError(
      "no-audio-document",
      `revision ${JSON.stringify(request.revisionId)} of project ` +
        `${JSON.stringify(request.projectId)} references no AudioDocument.`,
    );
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
    throw new AudioDocumentError(
      "storage-failure",
      `failed to read the AudioDocument ${ref}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    throw new AudioDocumentError(
      "invalid-document",
      `stored AudioDocument ${ref} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  assertAudioDocument(parsed);

  return {
    ref,
    projectId: request.projectId,
    revisionId: request.revisionId,
    document: parsed,
  };
}
