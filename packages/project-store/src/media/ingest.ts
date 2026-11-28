// FP28-asset-schema-media-cas — validated local media ingest (ACR-FACTORY-FP28-001
// §6.2/§6.3/§6.4/§6.5; node document §6 items 2-5, §9).
//
// `ingestAsset(projectId, source, declaredKind)` streams a LOCAL file (no network
// fetch), applies the I-3 path policy, the I-10 header/MIME + decode-bomb + size
// checks and the I-4 byte/wall-clock quota, then writes the bytes ONCE through the
// project's shared CAS byte writer (FP02 `createCasByteStore` — no second byte
// writer) and records the extended Asset row. Any violation fails closed with a
// typed {@link MediaAssetError}; nothing is stored and no partial file remains.
//
// A CAS hash is integrity, not a safety verdict (I-10): the hash is checked, but
// the header/limit checks gate everything and are never bypassed by a hash.
import { closeSync, openSync, readSync } from "node:fs";

import type { ProjectStoreConnection } from "../connection.js";
import { normalizeDeclaredMime, MAX_ASSET_BYTES } from "../cas/asset-admission.js";
import {
  CasByteStoreError,
  computeContentHash,
  createCasByteStore,
  type CasByteStore,
} from "../cas/byte-store.js";
import { isCasHash } from "../cas/hash.js";
import { CAS_CATEGORIES, computeCasPath } from "../cas/paths.js";
import { MediaAssetError } from "./errors.js";
import {
  detectMedia,
  isAssetKind,
  isKindCompatibleWithFamily,
  type AssetKind,
  type MediaFamily,
} from "./kinds.js";
import { assertDecodeBombLimits, readImageDimensions, type DecodeBombLimits } from "./limits.js";
import { resolveMediaSource } from "./path-policy.js";
import type { AssetSource as AssetSourceRecord } from "./asset-schema.js";

/** Read granularity while streaming a source file (bounded, never unbounded). */
const CHUNK_BYTES = 1024 * 1024;
/** How many leading bytes are retained for header / decode-bomb inspection. */
const HEADER_BYTES = 4096;

/** Default I-4 per-ingest byte ceiling (mirrors the shared CAS object ceiling). */
export const MAX_INGEST_BYTES = MAX_ASSET_BYTES;
/** Default I-4 per-ingest wall-clock ceiling, in milliseconds. */
export const DEFAULT_MAX_INGEST_WALL_CLOCK_MS = 120_000;

/** Input of {@link ingestAsset}: the §9 `(projectId, source, declaredKind)` triple. */
export interface IngestAssetInput {
  readonly projectId: string;
  /** A local filesystem path; never a URL (no network fetch, I-7). */
  readonly source: string;
  readonly declaredKind: AssetKind;
  /** Advisory declared media type; validated against the header, never trusted. */
  readonly declaredMimeType?: string;
  /** Declared license string (stored as metadata only; the gate is FP29). */
  readonly license?: string;
  /** Declared attribution string (stored as metadata only; the gate is FP29). */
  readonly attribution?: string;
  /** Required content address of the data schema for a `data` asset. */
  readonly dataSchemaHash?: string;
  /** Renderer-agnostic metadata (dimensions are added for images). */
  readonly meta?: Record<string, unknown>;
  /** Overridable for deterministic tests; defaults to now (ISO-8601). */
  readonly createdAt?: string;
}

/** Options of {@link ingestAsset}. */
export interface IngestAssetOptions {
  /** Host-supplied allowed source roots (I-3). Empty / omitted denies every source. */
  readonly allowedSourceRoots?: readonly string[];
  /** Per-ingest byte ceiling (I-4). Defaults to {@link MAX_INGEST_BYTES}. */
  readonly maxBytes?: number;
  /** Per-ingest wall-clock ceiling in ms (I-4). Defaults to {@link DEFAULT_MAX_INGEST_WALL_CLOCK_MS}. */
  readonly maxWallClockMs?: number;
  /** Decode-bomb limits (I-10). Defaults to {@link import("./limits.js").DEFAULT_DECODE_BOMB_LIMITS}. */
  readonly limits?: DecodeBombLimits;
  /** Deny sensitive directory names (I-3). Default `true`. */
  readonly denySensitiveDirectories?: boolean;
  /** Injectable clock (epoch ms) for deterministic quota tests. Defaults to `Date.now`. */
  readonly now?: () => number;
}

/** The result of a successful ingest: the Asset record and its `sha256:` ref. */
export interface IngestedAsset {
  readonly ref: string;
  readonly projectId: string;
  readonly kind: AssetKind;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly source: AssetSourceRecord;
  readonly license: string | null;
  readonly attribution: string | null;
  readonly schemaHash: string | null;
  readonly meta: Record<string, unknown> | null;
  readonly createdAt: string;
  /** True when this call wrote a new Asset row; false on an idempotent re-ingest. */
  readonly created: boolean;
}

interface ExistingAssetRow {
  readonly kind: string;
  readonly media_type: string | null;
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function projectExists(connection: ProjectStoreConnection, projectId: string): boolean {
  return connection.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId) !== undefined;
}

/** Maps a shared byte-store failure onto the ingest taxonomy. */
function mapByteStoreError(error: unknown): MediaAssetError | null {
  if (!(error instanceof CasByteStoreError)) return null;
  switch (error.code) {
    case "hash-mismatch":
      return new MediaAssetError("INGEST_HASH_MISMATCH", error.message);
    case "unsafe":
      return new MediaAssetError("INGEST_STORAGE_FAILURE", error.message);
    case "not-found":
    case "invalid-hash":
      return new MediaAssetError("INGEST_STORAGE_FAILURE", error.message);
  }
}

/**
 * Streams `realPath` into a bounded buffer, aborting as soon as the running byte
 * total would exceed `maxBytes` (I-4 "no unbounded reads") or the wall clock
 * exceeds `maxWallClockMs`. Returns the full bytes, the leading header slice and
 * the exact size. The file descriptor is always closed.
 */
function readSourceBounded(
  realPath: string,
  maxBytes: number,
  maxWallClockMs: number,
  now: () => number,
): { bytes: Uint8Array; header: Uint8Array; total: number } {
  const start = now();
  const fd = openSync(realPath, "r");
  const chunks: Uint8Array[] = [];
  let header = new Uint8Array(0);
  let total = 0;
  const buffer = new Uint8Array(CHUNK_BYTES);
  try {
    for (;;) {
      if (now() - start > maxWallClockMs) {
        throw new MediaAssetError(
          "INGEST_QUOTA",
          `ingest exceeded the wall-clock quota ${maxWallClockMs} ms and was aborted (I-4).`,
        );
      }
      const read = readSync(fd, buffer, 0, CHUNK_BYTES, null);
      if (read === 0) break;
      total += read;
      if (total > maxBytes) {
        throw new MediaAssetError(
          "INGEST_TOO_LARGE",
          `media source exceeds the byte ceiling ${maxBytes} (I-4/I-10); aborted while streaming.`,
        );
      }
      const chunk = buffer.slice(0, read);
      chunks.push(chunk);
      if (header.byteLength < HEADER_BYTES) {
        header = concat([header, chunk]).slice(0, HEADER_BYTES);
      }
    }
  } finally {
    closeSync(fd);
  }
  return { bytes: concat(chunks), header, total };
}

function normalizeDeclared(value: string | undefined, field: string): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new MediaAssetError("INGEST_INVALID_INPUT", `${field} must be a non-empty string.`);
  }
  return value;
}

/**
 * Validates and admits a local media file, storing its bytes once in the shared
 * CAS and recording the extended Asset row. Fails closed with a typed
 * {@link MediaAssetError} on any violation.
 */
export function ingestAsset(
  connection: ProjectStoreConnection,
  casRoot: string,
  input: IngestAssetInput,
  options: IngestAssetOptions = {},
): IngestedAsset {
  if (typeof input.projectId !== "string" || input.projectId.length === 0) {
    throw new MediaAssetError("INGEST_INVALID_INPUT", "projectId must be a non-empty string.");
  }
  if (!projectExists(connection, input.projectId)) {
    throw new MediaAssetError(
      "INGEST_PROJECT_NOT_FOUND",
      `no project with id ${JSON.stringify(input.projectId)} exists; refusing to ingest an asset.`,
    );
  }
  if (!isAssetKind(input.declaredKind)) {
    throw new MediaAssetError(
      "INGEST_UNKNOWN_KIND",
      `declaredKind ${JSON.stringify(input.declaredKind)} is not a known asset kind.`,
    );
  }

  const maxBytes = options.maxBytes ?? MAX_INGEST_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new MediaAssetError("INGEST_INVALID_INPUT", "maxBytes must be a positive safe integer.");
  }
  const maxWallClockMs = options.maxWallClockMs ?? DEFAULT_MAX_INGEST_WALL_CLOCK_MS;
  if (!Number.isSafeInteger(maxWallClockMs) || maxWallClockMs < 0) {
    throw new MediaAssetError(
      "INGEST_INVALID_INPUT",
      "maxWallClockMs must be a non-negative safe integer.",
    );
  }
  const now = options.now ?? (() => Date.now());

  // I-3 path policy first: never open a path that is not a real, allowed file.
  const resolved = resolveMediaSource(input.source, {
    allowedSourceRoots: options.allowedSourceRoots ?? [],
    ...(options.denySensitiveDirectories !== undefined
      ? { denySensitiveDirectories: options.denySensitiveDirectories }
      : {}),
  });

  const { bytes } = readSourceBounded(resolved.realPath, maxBytes, maxWallClockMs, now);
  return admitBytes(connection, casRoot, input, options, bytes, {
    type: "local-file",
    ref: resolved.sourceRef,
  });
}

/** Admit a bounded provider result using the same signature, decode and CAS checks as local media. */
export function ingestGeneratedAsset(
  connection: ProjectStoreConnection,
  casRoot: string,
  input: Omit<IngestAssetInput, "source" | "declaredKind"> & {
    declaredKind: "image" | "video" | "audio";
    bytes: Uint8Array;
    provenanceRef: string;
  },
): IngestedAsset {
  if (
    !projectExists(connection, input.projectId) ||
    !isCasHash(input.provenanceRef) ||
    input.bytes.length === 0 ||
    input.bytes.length > MAX_INGEST_BYTES
  ) {
    throw new MediaAssetError(
      "INGEST_INVALID_INPUT",
      "Invalid project, provenance or generated media size.",
    );
  }
  const cas = createCasByteStore(connection, casRoot);
  const source = JSON.parse(new TextDecoder().decode(cas.readObject(input.provenanceRef)));
  if (
    source?.kind !== "generated-media" ||
    source.projectId !== input.projectId ||
    source.assetRef !== computeContentHash(input.bytes)
  ) {
    throw new MediaAssetError(
      "INGEST_INVALID_INPUT",
      "Generated media does not match its project provenance.",
    );
  }
  return admitBytes(connection, casRoot, input, {}, input.bytes, {
    type: "generated",
    ref: input.provenanceRef,
  });
}

function admitBytes(
  connection: ProjectStoreConnection,
  casRoot: string,
  input: Omit<IngestAssetInput, "source">,
  options: IngestAssetOptions,
  bytes: Uint8Array,
  source: AssetSourceRecord,
): IngestedAsset {
  const header = bytes.subarray(0, HEADER_BYTES);
  const now = options.now ?? Date.now;

  // I-10: type from the header, never the extension or the declared MIME.
  const detected = detectMedia(header);
  if (detected === null) {
    throw new MediaAssetError(
      "INGEST_MIME_MISMATCH",
      "the file header matches no admitted media signature (I-10).",
    );
  }
  if (detected.family === null) {
    throw new MediaAssetError(
      "INGEST_MIME_MISMATCH",
      `the header is a detected executable/script payload (${detected.mimeType}), never an asset (I-10).`,
    );
  }
  const declaredMime = normalizeDeclaredMime(input.declaredMimeType ?? detected.mimeType);
  if (declaredMime !== detected.mimeType) {
    throw new MediaAssetError(
      "INGEST_MIME_MISMATCH",
      `declared type ${JSON.stringify(input.declaredMimeType)} disagrees with the file header ` +
        `${JSON.stringify(detected.mimeType)} (I-10).`,
    );
  }
  const family: MediaFamily = detected.family;
  if (!isKindCompatibleWithFamily(input.declaredKind, family)) {
    throw new MediaAssetError(
      "INGEST_MIME_MISMATCH",
      `declared kind ${JSON.stringify(input.declaredKind)} does not admit a ${family} header ` +
        `(${detected.mimeType}) (I-10).`,
    );
  }

  // I-10 decode-bomb limits (header-only; never decodes the content).
  assertDecodeBombLimits(bytes, detected.mimeType, options.limits);

  // Declared license/attribution (metadata only; the FP29 gate consumes them).
  const license = normalizeDeclared(input.license, "license");
  const attribution = normalizeDeclared(input.attribution, "attribution");
  let schemaHash: string | null = null;
  if (input.declaredKind === "data") {
    if (typeof input.dataSchemaHash !== "string" || !isCasHash(input.dataSchemaHash)) {
      throw new MediaAssetError(
        "INGEST_INVALID_INPUT",
        'a "data" asset requires a "sha256:<64 lowercase hex>" dataSchemaHash.',
      );
    }
    schemaHash = input.dataSchemaHash;
  } else if (input.dataSchemaHash !== undefined) {
    throw new MediaAssetError(
      "INGEST_INVALID_INPUT",
      'dataSchemaHash is only valid for a "data" asset.',
    );
  }

  const ref = computeContentHash(bytes);
  const byteStore: CasByteStore = createCasByteStore(connection, casRoot);
  let record;
  try {
    record = byteStore.putObject(bytes);
  } catch (error) {
    const mapped = mapByteStoreError(error);
    if (mapped !== null) throw mapped;
    throw error;
  }
  if (record.contentHash !== ref || record.sizeBytes !== bytes.byteLength) {
    throw new MediaAssetError(
      "INGEST_HASH_MISMATCH",
      `the stored object (${record.contentHash}, ${record.sizeBytes} B) does not match the ingested ` +
        `bytes (${ref}, ${bytes.byteLength} B); refusing to record the asset (I-10).`,
    );
  }

  const meta: Record<string, unknown> = { ...(input.meta ?? {}) };
  if (family === "image") {
    const dimensions = readImageDimensions(bytes, detected.mimeType);
    if (dimensions !== null) {
      if (meta["width"] === undefined) meta["width"] = dimensions.width;
      if (meta["height"] === undefined) meta["height"] = dimensions.height;
    }
  }
  const metaOrNull = Object.keys(meta).length > 0 ? meta : null;
  const createdAt = input.createdAt ?? new Date(now()).toISOString();

  connection.db.exec("BEGIN IMMEDIATE");
  try {
    const existing = connection.db
      .prepare("SELECT kind, media_type FROM assets WHERE project_id = ? AND id = ?")
      .get(input.projectId, ref) as unknown as ExistingAssetRow | undefined;
    let created: boolean;
    if (existing === undefined) {
      connection.db
        .prepare(
          "INSERT INTO assets " +
            "(id, project_id, kind, uri, meta_json, source_type, source_ref, license, attribution, " +
            "schema_hash, media_type, size_bytes, created_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          ref,
          input.projectId,
          input.declaredKind,
          null,
          metaOrNull === null ? null : JSON.stringify(metaOrNull),
          source.type,
          source.ref,
          license,
          attribution,
          schemaHash,
          detected.mimeType,
          bytes.byteLength,
          createdAt,
        );
      created = true;
    } else if (existing.kind === input.declaredKind && existing.media_type === detected.mimeType) {
      created = false;
    } else if (existing.media_type === null) {
      // A pre-FP28 row registered before any verified ingest: enrich it in place.
      connection.db
        .prepare(
          "UPDATE assets SET kind = ?, uri = ?, meta_json = ?, source_type = ?, source_ref = ?, " +
            "license = ?, attribution = ?, schema_hash = ?, media_type = ?, size_bytes = ?, " +
            "created_at = ? WHERE id = ? AND project_id = ?",
        )
        .run(
          input.declaredKind,
          null,
          metaOrNull === null ? null : JSON.stringify(metaOrNull),
          source.type,
          source.ref,
          license,
          attribution,
          schemaHash,
          detected.mimeType,
          bytes.byteLength,
          createdAt,
          ref,
          input.projectId,
        );
      created = false;
    } else {
      throw new MediaAssetError(
        "INGEST_STORAGE_FAILURE",
        `${ref} is already registered with kind ${JSON.stringify(existing.kind)} / media type ` +
          `${JSON.stringify(existing.media_type)}; refusing to re-admit the same bytes under a ` +
          "different identity.",
      );
    }

    // Register the CAS-lite metadata row so FP03 provenance can reference this
    // asset as an `asset` endpoint (bytes stay in the FS, AI-10).
    connection.db
      .prepare(
        "INSERT OR IGNORE INTO cas_assets " +
          "(content_hash, kind, fs_relative_path, registered_at) VALUES (?, ?, ?, ?)",
      )
      .run(ref, input.declaredKind, computeCasPath(ref, CAS_CATEGORIES.assets), createdAt);
    connection.db.exec("COMMIT");

    return {
      ref,
      projectId: input.projectId,
      kind: input.declaredKind,
      mediaType: detected.mimeType,
      sizeBytes: bytes.byteLength,
      source,
      license,
      attribution,
      schemaHash,
      meta: metaOrNull,
      createdAt,
      created,
    };
  } catch (error) {
    connection.db.exec("ROLLBACK");
    throw error;
  }
}

/** Declaration fields to set on an already-admitted asset row. */
export interface UpdateAssetDeclarationInput {
  readonly projectId: string;
  readonly assetRef: string;
  readonly license?: string | null;
  readonly attribution?: string | null;
  readonly meta?: Record<string, unknown> | null;
}

/**
 * FP30-FIX-01 — replace the DECLARATION (license / attribution / meta) of an
 * already-admitted asset row. Bytes, content address, kind and media type are
 * untouched (no re-hash, no CAS write). `ingestAsset` is idempotent by content
 * address and deliberately does not rewrite an existing row, so a derivative
 * that was first admitted inside the FP30 sandbox (which cannot carry the
 * license-by-copy declaration) is completed here by the derivation caller.
 *
 * @returns true when an asset row for `assetRef` of `projectId` was updated.
 */
export function updateAssetDeclaration(
  connection: ProjectStoreConnection,
  input: UpdateAssetDeclarationInput,
): boolean {
  const meta = input.meta === undefined || input.meta === null ? null : input.meta;
  const result = connection.db
    .prepare(
      "UPDATE assets SET license = ?, attribution = ?, meta_json = ? WHERE id = ? AND project_id = ?",
    )
    .run(
      input.license ?? null,
      input.attribution ?? null,
      meta === null ? null : JSON.stringify(meta),
      input.assetRef,
      input.projectId,
    );
  return Number(result.changes) > 0;
}
