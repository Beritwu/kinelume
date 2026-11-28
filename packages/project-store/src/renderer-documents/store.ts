// FP02-document-cas-resolver-registry — document admission and the single
// resolver/materializer path (ACR-FACTORY-FP02-001 §6.2, §6.3, §6.5, §6.7-§6.9;
// node document §6 items 1-9, §9 Interfaces).
//
// Admission (host-side only, never model-visible: I-1/I-2):
//
//   global canonical CAS bytes -> renderer-document ADMISSION -> project
//   membership -> (later, FP03/FP04) Shot binding
//
// Admission and resolution are project-scoped (ACR §6.1): both require the
// project to exist as a row in `projects`, so a project that does not exist
// cannot own an admission/membership or resolve a ref (FP02-FIX-01 finding C).
//
// `putRendererDocument` validates kind/version against the registry, the
// trusted host source, the I-4 byte ceiling, the I-10 archive policy and the
// registered kind's own validator (ACR §6.8), then writes the ONE canonical
// object (idempotent after verify-on-write) and, in one transaction, the
// admission record plus the project-scoped membership.
// Re-admission of the same bytes for the same document identity is an
// idempotent no-op; the same bytes admitted in a different project reuse the
// same physical object with zero copy.
//
// Resolution is the only dereference path: it authorizes on the project
// membership, checks the registry keying, re-reads and re-hashes the bytes
// (tampering detected) and returns a fresh verified copy. Adapters never learn
// the CAS layout. Every failure is one of the structured codes in ./errors.ts
// and no bytes are returned.
import type { ProjectStoreConnection } from "../connection.js";
import {
  CasByteStoreError,
  computeContentHash,
  createCasByteStore,
  type CasByteStore,
} from "../cas/byte-store.js";
import { MAX_CAS_OBJECT_BYTES } from "../cas/byte-store.js";
import { isCasHash } from "../cas/hash.js";
import { assertRendererBindingWritable } from "../legacy-renderer.js";
import { RendererDocumentError } from "./errors.js";
import type { RendererDocumentRegistry } from "./registry.js";

/** Default I-4 byte ceiling for one renderer document (mirrors MAX_CAS_OBJECT_BYTES). */
export const MAX_RENDERER_DOCUMENT_BYTES = MAX_CAS_OBJECT_BYTES;

/**
 * A trusted host source token for admitted bytes — a flat host identity such as
 * `host-authoring-seam` or `host:authoring`, never a filesystem path and never
 * a model-supplied value. Admission is a host/Core seam (I-1/I-2); this
 * validator enforces the non-path shape so a path can never be recorded.
 */
const TRUSTED_SOURCE_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,199}$/i;

export function assertTrustedDocumentSource(source: unknown): asserts source is string {
  if (typeof source !== "string" || !TRUSTED_SOURCE_PATTERN.test(source)) {
    throw new TypeError(
      "trustedSource must be a flat trusted-host token (no path separators, no \"..\", no " +
        `whitespace), got ${JSON.stringify(source)}.`,
    );
  }
}

function assertProjectId(projectId: unknown): asserts projectId is string {
  if (typeof projectId !== "string" || projectId.length === 0) {
    throw new TypeError(`projectId must be a non-empty string, got ${JSON.stringify(projectId)}.`);
  }
}

/**
 * True when `projectId` names a row in the `projects` table. Authorization for a
 * renderer-document admission or membership is project-scoped (ACR §6.1), so a
 * project that does not exist can never own an admission or membership
 * (FP02-FIX-01 finding C). The migration-007 tables also reference
 * `projects(id)`, so this is the structured-error layer over the DB-level guard.
 */
function projectExists(connection: ProjectStoreConnection, projectId: string): boolean {
  return connection.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId) !== undefined;
}

interface AdmissionRow {
  readonly admission_id: number;
  readonly project_id: string;
  readonly renderer_id: string;
  readonly document_kind: string;
  readonly document_version: string;
  readonly content_hash: string;
  readonly source: string;
  readonly admitted_at: string;
}

type RefClassification =
  | { readonly status: "admitted"; readonly admission: AdmissionRow }
  | { readonly status: "wrong-project" }
  | { readonly status: "membership-not-from-admission" }
  | { readonly status: "not-found" }
  | { readonly status: "legacy-document" }
  | { readonly status: "project-missing" };

/**
 * Classifies a ref relative to one project from the persisted rows alone:
 *
 *   * `admitted` — the project has a membership backed by a consistent
 *     admission record;
 *   * `membership-not-from-admission` — a membership row exists without a
 *     matching admission (never created by the admission pipeline);
 *   * `wrong-project` — the ref is admitted, but only for other projects;
 *   * `not-found` — the bytes exist in CAS only as a non-document view;
 *   * `legacy-document` — no stored bytes at all: a declaration (legacy
 *     synthetic refs and other never-admitted hashes);
 *   * `project-missing` — the project itself is not registered, so it has no
 *     authorization scope (FP02-FIX-01 finding C).
 */
function classifyRendererDocumentRef(
  connection: ProjectStoreConnection,
  projectId: string,
  ref: string,
): RefClassification {
  // A project that does not exist has no authorization scope: it can neither
  // own an admission/membership nor resolve one (FP02-FIX-01 finding C).
  if (!projectExists(connection, projectId)) {
    return { status: "project-missing" };
  }

  const membership = connection.db
    .prepare(
      "SELECT admission_id FROM project_renderer_documents WHERE project_id = ? AND content_hash = ?",
    )
    .get(projectId, ref) as unknown as { admission_id: number } | undefined;

  if (membership !== undefined) {
    const admission = connection.db
      .prepare(
        "SELECT admission_id, project_id, renderer_id, document_kind, document_version, " +
          "content_hash, source, admitted_at FROM renderer_document_admissions WHERE admission_id = ?",
      )
      .get(membership.admission_id) as unknown as AdmissionRow | undefined;
    if (
      admission === undefined ||
      admission.project_id !== projectId ||
      admission.content_hash !== ref
    ) {
      return { status: "membership-not-from-admission" };
    }
    return { status: "admitted", admission };
  }

  const admissionsElsewhere = connection.db
    .prepare("SELECT DISTINCT project_id FROM renderer_document_admissions WHERE content_hash = ?")
    .all(ref) as unknown as Array<{ project_id: string }>;
  if (admissionsElsewhere.some((row) => row.project_id !== projectId)) {
    return { status: "wrong-project" };
  }
  if (admissionsElsewhere.length > 0) {
    // An admission for this project without a membership row is corrupt state.
    return { status: "membership-not-from-admission" };
  }

  const storedObject = connection.db
    .prepare("SELECT 1 FROM cas_objects WHERE content_hash = ?")
    .get(ref);
  if (storedObject !== undefined) {
    return { status: "not-found" };
  }
  return { status: "legacy-document" };
}

function throwClassification(
  classification: Exclude<RefClassification, { status: "admitted" }>,
  projectId: string,
  ref: string,
): never {
  switch (classification.status) {
    case "wrong-project":
      throw new RendererDocumentError(
        "wrong-project",
        `project ${JSON.stringify(projectId)} has no membership for ${ref}; the document is ` +
          "admitted to a different project and cannot be resolved or executed here.",
        { projectId, ref },
      );
    case "membership-not-from-admission":
      throw new RendererDocumentError(
        "membership-not-from-admission",
        `the membership for project ${JSON.stringify(projectId)} and ${ref} is not backed by an ` +
          "admission record; only admission creates memberships, so this row is rejected.",
        { projectId, ref },
      );
    case "not-found":
      throw new RendererDocumentError(
        "not-found",
        `${ref} exists in CAS only as a non-document view; no admitted renderer document is ` +
          `registered for project ${JSON.stringify(projectId)}.`,
        { projectId, ref },
      );
    case "legacy-document":
      throw new RendererDocumentError(
        "legacy-document",
        `${ref} is a document declaration without admitted bytes (legacy synthetic refs and ` +
          "other never-admitted hashes stay declarations and are never reclassified as bytes).",
        { projectId, ref },
      );
    case "project-missing":
      throw new RendererDocumentError(
        "wrong-project",
        `project ${JSON.stringify(projectId)} is not a registered project; renderer-document ` +
          "admission and resolution require an existing project (FP02-FIX-01 finding C).",
        { projectId, ref },
      );
  }
}

/** Input of {@link assertRendererDocumentAdmitted}. */
export interface AssertRendererDocumentAdmittedInput {
  readonly projectId: string;
  readonly rendererId: string;
  readonly kind: string;
  readonly ref: string;
}

/**
 * Write-time admission guard for Shot document bindings (node document §6 item
 * 7: the check `updateShotCommand` must run before persisting a renderer /
 * document-ref patch). DB-only and byte-free: a binding may only reference a
 * document whose project membership came from admission. Throws
 * {@link RendererDocumentError} with the matching structured code.
 */
export function assertRendererDocumentAdmitted(
  connection: ProjectStoreConnection,
  input: AssertRendererDocumentAdmittedInput,
): void {
  assertProjectId(input.projectId);
  if (!isCasHash(input.ref)) {
    throw new RendererDocumentError(
      "legacy-document",
      `the document ref ${JSON.stringify(input.ref)} is not a "sha256:<64 lowercase hex>" ` +
        "content handle, so it cannot name admitted bytes.",
      { projectId: input.projectId, ref: input.ref },
    );
  }
  const classification = classifyRendererDocumentRef(connection, input.projectId, input.ref);
  if (classification.status !== "admitted") {
    throwClassification(classification, input.projectId, input.ref);
  }
  const admission = classification.admission;
  if (admission.renderer_id !== input.rendererId || admission.document_kind !== input.kind) {
    throw new RendererDocumentError(
      "wrong-kind-or-version",
      `${input.ref} is admitted as ${JSON.stringify(admission.renderer_id)}/` +
        `${JSON.stringify(admission.document_kind)} but the binding claims ` +
        `${JSON.stringify(input.rendererId)}/${JSON.stringify(input.kind)}.`,
      { projectId: input.projectId, ref: input.ref, rendererId: input.rendererId, kind: input.kind },
    );
  }
}

/**
 * Input of {@link assertEscapeHatchDocumentAdmitted}.
 *
 * The `EscapeHatch` entity has no `kind` field (its schema is frozen:
 * `escape-hatch.schema.json` carries only `rendererId` and `documentRef`), so the
 * document kind is taken from the admission record rather than the caller.
 */
export interface AssertEscapeHatchDocumentAdmittedInput {
  readonly projectId: string;
  readonly rendererId: string;
  readonly ref: string;
}

/**
 * ACR-FACTORY-FP50-001 §6 item 3 (B4a): the write-time admission guard for the
 * second document-carrying Shot field, `escapeHatch`. It applies the SAME
 * classification as {@link assertRendererDocumentAdmitted} — the ref must be
 * admitted for the owning project and the admission's `renderer_id` must equal
 * the escape hatch's `rendererId` — but takes the document kind from the
 * admission itself, because the frozen `EscapeHatch` entity has no `kind`. A
 * read-only legacy renderer id (`canvas`) is refused exactly as a new binding
 * write is ({@link assertRendererBindingWritable}). DB-only and byte-free;
 * throws {@link RendererDocumentError} with the matching structured code.
 */
export function assertEscapeHatchDocumentAdmitted(
  connection: ProjectStoreConnection,
  input: AssertEscapeHatchDocumentAdmittedInput,
): void {
  assertProjectId(input.projectId);
  assertRendererBindingWritable(input.rendererId);
  if (!isCasHash(input.ref)) {
    throw new RendererDocumentError(
      "legacy-document",
      `the escape-hatch document ref ${JSON.stringify(input.ref)} is not a ` +
        '"sha256:<64 lowercase hex>" content handle, so it cannot name admitted bytes.',
      { projectId: input.projectId, ref: input.ref },
    );
  }
  const classification = classifyRendererDocumentRef(connection, input.projectId, input.ref);
  if (classification.status !== "admitted") {
    throwClassification(classification, input.projectId, input.ref);
  }
  const admission = classification.admission;
  if (admission.renderer_id !== input.rendererId) {
    throw new RendererDocumentError(
      "wrong-kind-or-version",
      `${input.ref} is admitted as ${JSON.stringify(admission.renderer_id)} but the escape hatch ` +
        `claims ${JSON.stringify(input.rendererId)}.`,
      { projectId: input.projectId, ref: input.ref, rendererId: input.rendererId },
    );
  }
}

/** Input of {@link RendererDocumentStore.putRendererDocument}. */
export interface PutRendererDocumentInput {
  readonly projectId: string;
  readonly rendererId: string;
  readonly kind: string;
  readonly version: string;
  readonly bytes: Uint8Array;
  /** Trusted host source token (never a model-supplied path). */
  readonly trustedSource: string;
}

/** Result of one admission (or idempotent re-admission). */
export interface RendererDocumentAdmission {
  readonly ref: string;
  readonly projectId: string;
  readonly rendererId: string;
  readonly kind: string;
  readonly version: string;
  readonly sizeBytes: number;
  readonly admissionId: number;
  /** True when this call wrote the canonical physical object; false on reuse/no-op. */
  readonly created: boolean;
}

/** Input of {@link RendererDocumentStore.resolveRendererDocument}. */
export interface ResolveRendererDocumentRequest {
  readonly projectId: string;
  readonly ref: string;
  /**
   * Optional binding identity to check against the admission (rendererId and
   * document kind from the Shot's RendererBinding, version when known). A
   * disagreement fails closed as `wrong-kind-or-version`.
   */
  readonly expected?: {
    readonly rendererId?: string;
    readonly kind?: string;
    readonly version?: string;
  };
}

/** A Core-controlled read-only materialization of verified bytes. */
export interface ResolvedRendererDocument {
  readonly ref: string;
  readonly projectId: string;
  readonly rendererId: string;
  readonly kind: string;
  readonly version: string;
  readonly sizeBytes: number;
  readonly admissionId: number;
  /** A fresh copy of the re-verified bytes; the adapter never sees a CAS path. */
  readonly bytes: Uint8Array;
}

export interface RendererDocumentStoreOptions {
  /**
   * I-4 byte ceiling for one renderer document. Defaults to
   * {@link MAX_RENDERER_DOCUMENT_BYTES}; injectable so tests can exercise the
   * ceiling without allocating a production-sized document.
   */
  readonly maxDocumentBytes?: number;
}

/** The single resolver/materializer registry instance bound to a store. */
export interface RendererDocumentStore {
  readonly casRoot: string;
  /** The admission path; creates the canonical object if absent and the project membership. */
  putRendererDocument(input: PutRendererDocumentInput): RendererDocumentAdmission;
  /** The only dereference path; verifies and returns bytes or a structured error. */
  resolveRendererDocument(request: ResolveRendererDocumentRequest): ResolvedRendererDocument;
}

/** Archive signatures a renderer document may never be (I-10 "hostile archive"). */
function archiveKindFor(bytes: Uint8Array): string | null {
  const has = (offset: number, signature: readonly number[]): boolean => {
    if (bytes.length < offset + signature.length) return false;
    for (let index = 0; index < signature.length; index += 1) {
      if (bytes[offset + index] !== signature[index]) return false;
    }
    return true;
  };
  if (has(0, [0x50, 0x4b, 0x03, 0x04]) || has(0, [0x50, 0x4b, 0x05, 0x06]) || has(0, [0x50, 0x4b, 0x07, 0x08])) {
    return "zip";
  }
  if (has(0, [0x1f, 0x8b])) return "gzip";
  if (has(0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return "7z";
  if (has(0, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) return "rar";
  if (has(0, [0x42, 0x5a, 0x68])) return "bzip2";
  if (has(0, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return "xz";
  if (has(257, [0x75, 0x73, 0x74, 0x61, 0x72])) return "tar";
  return null;
}

function mapCasByteStoreError(
  error: unknown,
  projectId: string,
  ref: string,
): RendererDocumentError | null {
  if (!(error instanceof CasByteStoreError)) return null;
  switch (error.code) {
    case "not-found":
      return new RendererDocumentError("not-found", error.message, { projectId, ref });
    case "hash-mismatch":
      return new RendererDocumentError("hash-mismatch", error.message, { projectId, ref });
    case "unsafe":
      return new RendererDocumentError("unsafe", error.message, { projectId, ref });
    case "invalid-hash":
      return new RendererDocumentError("not-found", error.message, { projectId, ref });
  }
}

/**
 * Creates the renderer-document admission/resolver store over one connection,
 * the trusted `casRoot` byte-store directory and the single registry. This is
 * the only admission API and the only dereference path for renderer documents
 * (ACR-FACTORY-FP02-001 §6.5).
 */
export function createRendererDocumentStore(
  connection: ProjectStoreConnection,
  casRoot: string,
  registry: RendererDocumentRegistry,
  options: RendererDocumentStoreOptions = {},
): RendererDocumentStore {
  const byteStore: CasByteStore = createCasByteStore(connection, casRoot);
  const maxDocumentBytes = options.maxDocumentBytes ?? MAX_RENDERER_DOCUMENT_BYTES;
  if (!Number.isSafeInteger(maxDocumentBytes) || maxDocumentBytes <= 0) {
    throw new TypeError(
      `maxDocumentBytes must be a positive safe integer, got ${JSON.stringify(options.maxDocumentBytes)}.`,
    );
  }

  /**
   * Writes the canonical object, mapping a byte-store failure to the matching
   * structured renderer-document code (I-3 path/junction `unsafe`, on-disk
   * `hash-mismatch`, `not-found`). The store guarantees that every failure is
   * one of the codes in ./errors.ts; admission must honour that too, not leak a
   * raw `CasByteStoreError`.
   */
  function putCanonicalObject(
    bytes: Uint8Array,
    ref: string,
    projectId: string,
  ): ReturnType<CasByteStore["putObject"]> {
    try {
      return byteStore.putObject(bytes);
    } catch (error) {
      const mapped = mapCasByteStoreError(error, projectId, ref);
      if (mapped !== null) throw mapped;
      throw error;
    }
  }

  function putRendererDocument(input: PutRendererDocumentInput): RendererDocumentAdmission {
    assertProjectId(input.projectId);
    if (!projectExists(connection, input.projectId)) {
      // Fail closed before any byte, admission or membership is written: a
      // project that does not exist cannot own an admission or membership
      // (FP02-FIX-01 finding C; the 007 tables also reference projects(id)).
      throw new RendererDocumentError(
        "wrong-project",
        `project ${JSON.stringify(input.projectId)} is not a registered project; refusing to ` +
          "admit a renderer document for a project that does not exist.",
        { projectId: input.projectId },
      );
    }
    if (typeof input.rendererId !== "string" || input.rendererId.length === 0) {
      throw new TypeError("rendererId must be a non-empty string.");
    }
    if (typeof input.kind !== "string" || input.kind.length === 0) {
      throw new TypeError("kind must be a non-empty string.");
    }
    if (typeof input.version !== "string" || input.version.length === 0) {
      throw new TypeError("version must be a non-empty string.");
    }
    assertTrustedDocumentSource(input.trustedSource);
    if (!(input.bytes instanceof Uint8Array)) {
      throw new TypeError("bytes must be a Uint8Array of raw document bytes.");
    }

    // Unknown executable kinds are refused before any byte is stored: unknown
    // bytes may exist as a generic blob, never as an executable document.
    const registration = registry.lookup(input.rendererId, input.kind);
    if (registration === undefined) {
      throw new RendererDocumentError(
        "unregistered-kind",
        `no resolver is registered for renderer ${JSON.stringify(input.rendererId)} and document ` +
          `kind ${JSON.stringify(input.kind)}; unknown renderer document kinds are not executable.`,
        { projectId: input.projectId, rendererId: input.rendererId, kind: input.kind },
      );
    }
    if (!registration.versions.includes(input.version)) {
      throw new RendererDocumentError(
        "wrong-kind-or-version",
        `version ${JSON.stringify(input.version)} of ${JSON.stringify(input.rendererId)}/` +
          `${JSON.stringify(input.kind)} is not registered (supported: ` +
          `${JSON.stringify(registration.versions)}).`,
        {
          projectId: input.projectId,
          rendererId: input.rendererId,
          kind: input.kind,
          version: input.version,
        },
      );
    }

    if (input.bytes.byteLength > maxDocumentBytes) {
      throw new RendererDocumentError(
        "unsafe",
        `document exceeds the byte ceiling (I-4): ${input.bytes.byteLength} > ${maxDocumentBytes}.`,
        { projectId: input.projectId, kind: input.kind, version: input.version },
      );
    }
    const archiveKind = archiveKindFor(input.bytes);
    if (archiveKind !== null) {
      throw new RendererDocumentError(
        "unsafe",
        `refusing to admit a ${archiveKind} archive as a renderer document (I-10).`,
        { projectId: input.projectId, kind: input.kind, version: input.version },
      );
    }

    // ACR-FACTORY-FP02-001 §6.8: raw/generic bytes must pass the registered
    // kind's own validator before they can become an executable document. This
    // is the last gate before the canonical object is written and before the
    // admission/membership rows are created, so a rejection leaves the CAS and
    // the membership tables untouched (a generic blob is never promoted by
    // registration alone). A validator rejection is mapped to the existing
    // `wrong-kind-or-version` code: the bytes are not a valid instance of the
    // claimed (rendererId, kind, version), which is what that code already
    // means for the admission identity.
    try {
      registration.validate(input.bytes, { version: input.version });
    } catch (error) {
      throw new RendererDocumentError(
        "wrong-kind-or-version",
        `the bytes are not a valid ${JSON.stringify(input.rendererId)}/` +
          `${JSON.stringify(input.kind)}@${JSON.stringify(input.version)} document: ` +
          `${error instanceof Error ? error.message : String(error)}`,
        {
          projectId: input.projectId,
          rendererId: input.rendererId,
          kind: input.kind,
          version: input.version,
        },
      );
    }

    const ref = computeContentHash(input.bytes);

    const current = classifyRendererDocumentRef(connection, input.projectId, ref);
    if (current.status === "admitted") {
      const existing = current.admission;
      if (
        existing.renderer_id === input.rendererId &&
        existing.document_kind === input.kind &&
        existing.document_version === input.version
      ) {
        // Idempotent re-admission: verify-on-write and reuse the object.
        const record = putCanonicalObject(input.bytes, ref, input.projectId);
        return {
          ref,
          projectId: input.projectId,
          rendererId: existing.renderer_id,
          kind: existing.document_kind,
          version: existing.document_version,
          sizeBytes: record.sizeBytes,
          admissionId: existing.admission_id,
          created: false,
        };
      }
      throw new RendererDocumentError(
        "wrong-kind-or-version",
        `${ref} is already admitted for project ${JSON.stringify(input.projectId)} as ` +
          `${JSON.stringify(existing.renderer_id)}/${JSON.stringify(existing.document_kind)}@` +
          `${JSON.stringify(existing.document_version)}; refusing to re-admit the same bytes under ` +
          "a second document identity.",
        { projectId: input.projectId, ref },
      );
    }
    if (current.status === "membership-not-from-admission" || current.status === "project-missing") {
      throwClassification(current, input.projectId, ref);
    }

    // Same bytes may already exist as a generic asset/blob; the SAME physical
    // object is reused with zero copy, and admission runs again on this path.
    const objectExistedBefore = byteStore.statObject(ref) !== null;
    const record = putCanonicalObject(input.bytes, ref, input.projectId);

    connection.db.exec("BEGIN");
    try {
      const admittedAt = new Date().toISOString();
      const insert = connection.db
        .prepare(
          "INSERT INTO renderer_document_admissions " +
            "(project_id, renderer_id, document_kind, document_version, content_hash, source, admitted_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          input.projectId,
          input.rendererId,
          input.kind,
          input.version,
          ref,
          input.trustedSource,
          admittedAt,
        );
      const admissionId = Number(insert.lastInsertRowid);
      connection.db
        .prepare(
          "INSERT INTO project_renderer_documents (project_id, content_hash, admission_id, created_at) " +
            "VALUES (?, ?, ?, ?)",
        )
        .run(input.projectId, ref, admissionId, admittedAt);
      connection.db.exec("COMMIT");
      return {
        ref,
        projectId: input.projectId,
        rendererId: input.rendererId,
        kind: input.kind,
        version: input.version,
        sizeBytes: record.sizeBytes,
        admissionId,
        created: !objectExistedBefore,
      };
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
  }

  function resolveRendererDocument(
    request: ResolveRendererDocumentRequest,
  ): ResolvedRendererDocument {
    assertProjectId(request.projectId);
    if (!isCasHash(request.ref)) {
      throw new RendererDocumentError(
        "not-found",
        `${JSON.stringify(request.ref)} is not a "sha256:<64 lowercase hex>" content handle, so ` +
          "no admitted document can be found for it.",
        { projectId: request.projectId, ref: String(request.ref) },
      );
    }

    const classification = classifyRendererDocumentRef(connection, request.projectId, request.ref);
    if (classification.status !== "admitted") {
      throwClassification(classification, request.projectId, request.ref);
    }
    const admission = classification.admission;

    // Keyed by rendererId plus document kind and version (ACR §6.5).
    const registration = registry.lookup(admission.renderer_id, admission.document_kind);
    if (registration === undefined) {
      throw new RendererDocumentError(
        "unregistered-kind",
        `no resolver is registered for renderer ${JSON.stringify(admission.renderer_id)} and ` +
          `document kind ${JSON.stringify(admission.document_kind)}; unknown renderer document ` +
          "kinds are not executable.",
        {
          projectId: request.projectId,
          ref: request.ref,
          rendererId: admission.renderer_id,
          kind: admission.document_kind,
        },
      );
    }
    if (!registration.versions.includes(admission.document_version)) {
      throw new RendererDocumentError(
        "wrong-kind-or-version",
        `document version ${JSON.stringify(admission.document_version)} of ` +
          `${JSON.stringify(admission.renderer_id)}/${JSON.stringify(admission.document_kind)} is ` +
          `not registered (supported: ${JSON.stringify(registration.versions)}).`,
        {
          projectId: request.projectId,
          ref: request.ref,
          rendererId: admission.renderer_id,
          kind: admission.document_kind,
          version: admission.document_version,
        },
      );
    }

    const expected = request.expected;
    if (expected !== undefined) {
      const mismatch =
        (expected.rendererId !== undefined && expected.rendererId !== admission.renderer_id) ||
        (expected.kind !== undefined && expected.kind !== admission.document_kind) ||
        (expected.version !== undefined && expected.version !== admission.document_version);
      if (mismatch) {
        throw new RendererDocumentError(
          "wrong-kind-or-version",
          `the binding identity (${JSON.stringify(expected)}) disagrees with the admission ` +
            `(${JSON.stringify({
              rendererId: admission.renderer_id,
              kind: admission.document_kind,
              version: admission.document_version,
            })}).`,
          {
            projectId: request.projectId,
            ref: request.ref,
            rendererId: admission.renderer_id,
            kind: admission.document_kind,
            version: admission.document_version,
          },
        );
      }
    }

    let bytes: Uint8Array;
    try {
      bytes = byteStore.readObject(request.ref);
    } catch (error) {
      const mapped = mapCasByteStoreError(error, request.projectId, request.ref);
      if (mapped !== null) throw mapped;
      throw error;
    }
    if (bytes.byteLength > maxDocumentBytes) {
      throw new RendererDocumentError(
        "unsafe",
        `document exceeds the byte ceiling (I-4): ${bytes.byteLength} > ${maxDocumentBytes}.`,
        { projectId: request.projectId, ref: request.ref },
      );
    }
    const archiveKind = archiveKindFor(bytes);
    if (archiveKind !== null) {
      throw new RendererDocumentError(
        "unsafe",
        `refusing to materialize a ${archiveKind} archive as a renderer document (I-10).`,
        { projectId: request.projectId, ref: request.ref },
      );
    }

    return {
      ref: request.ref,
      projectId: request.projectId,
      rendererId: admission.renderer_id,
      kind: admission.document_kind,
      version: admission.document_version,
      sizeBytes: bytes.byteLength,
      admissionId: admission.admission_id,
      bytes,
    };
  }

  return { casRoot, putRendererDocument, resolveRendererDocument };
}
