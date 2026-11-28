// M3 (VM-REQ-PRODUCTION-ASSETS-001 P3) / S1 / S3
// (VM-REQ-RUNTIME-ASSET-SEPARATION-001) — Local immutable versioned Asset
// Library store, Visual QA / digest / compatibility verifier, scope-filtered
// catalog, and pure `materializeLibraryItem` planner.
//
// S3 adds durable installation & activation facts (RA-09/RA-11) SEPARATE from
// the immutable package files:
//   * optional SQLite `library_installations` (migration 024), or an atomic
//     `<rootDir>/installations.json` fallback when no connection is supplied;
//   * restart recovery re-reads each persisted package and re-evaluates host
//     compatibility + required dependency bytes, never trusting a stale `ready`;
//   * same `id@version@digest` install is idempotent, same `id@version` with a
//     different digest fails closed with `LIBRARY_VERSION_CONFLICT`, and a
//     missing dependency never leaves a ghost `ready` entry;
//   * the real proof verifier (`proof.ts`, RA-12) decides `verified`, while the
//     publisher's declaration is preserved verbatim.
//
// V1 behaviour is preserved exactly (same validation, same digest, same
// materialization). V2 packages are strictly validated and digest-checked over
// the full immutable payload.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";

import type { ProjectStoreConnection } from "@motion/project-store";

import {
  LibraryError,
  type AnyLibraryPublicationEnvelope,
  type LibraryHostCompatibility,
  type LibraryInstallRecord,
  type LibraryInstallStatus,
  type LibraryItemKind,
  type LibraryItemPin,
  type LibraryLocalProof,
  type LibraryPublicationEnvelope,
  type LibraryPublicationEnvelopeV2,
  type LibraryProvenance,
  type LibraryRequires,
  type LibraryRequiresV2,
  type LibraryScope,
  type LibraryV2Kind,
  type LibraryVerificationStatus,
  type LibraryViewerScope,
  type LibraryVisualQaProof,
  type MaterializeLibraryItemInput,
  type MaterializedLibraryPlan,
} from "./contract.js";
import { evaluateLibraryCompatibility } from "./compatibility.js";
import { computeLibraryPayloadDigest, formatLibraryPinKey } from "./digest.js";
import { planLibraryMaterialization } from "./materialize.js";
import { verifyLibraryProof, type LibraryProofVerificationResult } from "./proof.js";
import { isLibraryEnvelopeV2, validateLibraryEnvelopeV2 } from "./validation.js";

export { computeLibraryPayloadDigest, formatLibraryPinKey } from "./digest.js";

export interface LocalAssetLibraryOptions {
  /**
   * Optional persistent project-store connection. When present, install facts
   * are written to `library_installations` (migration 024); when absent the
   * store falls back to an atomic `<rootDir>/installations.json`.
   */
  readonly connection?: ProjectStoreConnection;
  /**
   * The host capabilities known at construction time. Used by restart recovery
   * to re-evaluate every persisted `ready`/`review-pending` record; a `ready`
   * that no longer satisfies the current host becomes `incompatible`.
   */
  readonly hostCompatibility?: LibraryHostCompatibility;
  /** Optional dependency-bytes existence probe (RA-09/RA-11). */
  readonly hasCasObject?: (ref: string) => boolean;
  /** Optional dependency-bytes reader; bytes are re-hashed against `ref`. */
  readonly readCasObject?: (ref: string) => Uint8Array | null;
}

export interface InstallPackageOptions {
  /**
   * When true, an unverified proof (legacy boolean, declaration, missing or
   * tampered evidence) activates as `review-pending` instead of `ready`.
   */
  readonly requireVerifiedProof?: boolean;
  /**
   * Require the declared dependency closure to be verifiable. When no reader is
   * available, a package with dependencies fails closed as `missing-dependency`.
   */
  readonly verifyDependencies?: boolean;
  /** Per-call overrides for the construction-time dependency probes. */
  readonly hasCasObject?: (ref: string) => boolean;
  readonly readCasObject?: (ref: string) => Uint8Array | null;
}

export interface ListInstallRecordsOptions {
  /** Exact activation scope key to filter by (project > workspace > global). */
  readonly viewerScope?: LibraryViewerScope;
  readonly pin?: LibraryItemPin;
  readonly status?: LibraryInstallStatus;
}

function isSafeSegment(value: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(value) && !value.includes("..");
}

function isScopeVisibleTo(
  itemScope: LibraryScope,
  viewerScope: { readonly projectId?: string; readonly workspaceId?: string },
): boolean {
  if (itemScope.kind === "global") return true;
  if (itemScope.kind === "workspace") {
    return (
      viewerScope.workspaceId !== undefined && viewerScope.workspaceId === itemScope.workspaceId
    );
  }
  return viewerScope.projectId !== undefined && viewerScope.projectId === itemScope.projectId;
}

function isDependencyScopeCompatible(targetScope: LibraryScope, depScope: LibraryScope): boolean {
  if (depScope.kind === "global") return true;
  if (targetScope.kind === "global") return false;
  if (depScope.kind === "workspace") {
    return targetScope.kind === "workspace" && targetScope.workspaceId === depScope.workspaceId;
  }
  return targetScope.kind === "project" && targetScope.projectId === depScope.projectId;
}

function envelopeRequires(
  envelope: AnyLibraryPublicationEnvelope,
): LibraryRequires | LibraryRequiresV2 {
  if (isLibraryEnvelopeV2(envelope)) return envelope.requires ?? envelope.payload.requires;
  return envelope.requires;
}

/**
 * The authoritative scope: the V2 payload's immutable `declaredScope` (with an
 * optional matching envelope mirror), or the V1 envelope scope.
 */
function dependencyScopeOf(envelope: AnyLibraryPublicationEnvelope): LibraryScope {
  if (isLibraryEnvelopeV2(envelope)) return envelope.scope ?? envelope.payload.declaredScope;
  return envelope.scope;
}

function envelopeProvenance(envelope: AnyLibraryPublicationEnvelope): LibraryProvenance {
  if (isLibraryEnvelopeV2(envelope)) return envelope.provenance ?? envelope.payload.provenance;
  return envelope.provenance;
}

/** Assert the scope closure for every dependency (AC-13, unchanged for V2). */
function assertDependencyScopes(
  targetScope: LibraryScope,
  dependencies: readonly { readonly ref: string; readonly scope: LibraryScope }[],
): void {
  for (const dep of dependencies) {
    if (!isDependencyScopeCompatible(targetScope, dep.scope)) {
      throw new LibraryError(
        "LIBRARY_SCOPE_VIOLATION",
        `Dependency ${dep.ref} has narrower scope (${dep.scope.kind}) than package scope (${targetScope.kind}); refusing promotion.`,
      );
    }
  }
}

/** Validate a V1 envelope exactly as M3 did (same messages and proof gate). */
function assertV1EnvelopeValid(envelope: LibraryPublicationEnvelope): string {
  if (!isSafeSegment(envelope.pin.id) || !isSafeSegment(envelope.pin.version)) {
    throw new LibraryError(
      "LIBRARY_INVALID_INPUT",
      `Invalid package id/version: ${envelope.pin.id}@${envelope.pin.version}`,
    );
  }
  const expectedDigest = computeLibraryPayloadDigest(envelope.payload);
  if (envelope.pin.digest !== expectedDigest) {
    throw new LibraryError(
      "LIBRARY_DIGEST_MISMATCH",
      `Pin digest ${envelope.pin.digest} does not match payload digest ${expectedDigest}.`,
    );
  }
  if (!envelope.proof.passed || envelope.proof.candidateDigest !== expectedDigest) {
    throw new LibraryError(
      "LIBRARY_PROOF_INVALID",
      `Publication proof is missing, failed, or bound to a different digest (${envelope.proof.candidateDigest} vs ${expectedDigest}).`,
    );
  }
  if (!envelope.provenance.license || !envelope.provenance.sourceUrl) {
    throw new LibraryError(
      "LIBRARY_INVALID_INPUT",
      "Publication provenance must declare both sourceUrl and license.",
    );
  }
  assertDependencyScopes(envelope.scope, envelope.payload.dependencies);
  return expectedDigest;
}

/** Validate a V2 envelope strictly (closed schema + full-payload digest). */
function assertV2EnvelopeValid(envelope: LibraryPublicationEnvelopeV2): string {
  const result = validateLibraryEnvelopeV2(envelope);
  if (!result.valid) {
    const first = result.issues[0];
    const code =
      first?.code === "LIBRARY_DIGEST_MISMATCH"
        ? "LIBRARY_DIGEST_MISMATCH"
        : first?.code === "LIBRARY_KIND_NOT_READY"
          ? "LIBRARY_KIND_NOT_READY"
          : "LIBRARY_INVALID_INPUT";
    throw new LibraryError(
      code,
      `Invalid V2 package: ${result.issues
        .map(
          (issue) =>
            `${issue.path.length === 0 ? "<root>" : issue.path} (${issue.code}): ${issue.message}`,
        )
        .join("; ")}`,
    );
  }
  const expectedDigest = computeLibraryPayloadDigest(envelope.payload);
  if (envelope.pin.digest !== expectedDigest) {
    throw new LibraryError(
      "LIBRARY_DIGEST_MISMATCH",
      `Pin digest ${envelope.pin.digest} does not match payload digest ${expectedDigest}.`,
    );
  }
  const provenance = envelopeProvenance(envelope);
  if (!provenance.license || !provenance.sourceUrl) {
    throw new LibraryError(
      "LIBRARY_INVALID_INPUT",
      "Publication provenance must declare both sourceUrl and license.",
    );
  }
  assertDependencyScopes(envelope.payload.declaredScope, envelope.payload.dependencies);
  return expectedDigest;
}

function assertEnvelopeValid(envelope: AnyLibraryPublicationEnvelope): void {
  if (isLibraryEnvelopeV2(envelope)) {
    assertV2EnvelopeValid(envelope);
    return;
  }
  assertV1EnvelopeValid(envelope);
}

function activationScopeKey(viewerScope: LibraryViewerScope): string {
  if (viewerScope.projectId !== undefined) return `project:${viewerScope.projectId}`;
  if (viewerScope.workspaceId !== undefined) return `workspace:${viewerScope.workspaceId}`;
  return "global";
}

function recordKey(scopeKey: string, pinKey: string): string {
  return `${scopeKey}\u0000${pinKey}`;
}

function sha256OfBytes(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function dependencyIssues(
  envelope: AnyLibraryPublicationEnvelope,
  reader: {
    readonly readObject?: ((ref: string) => Uint8Array | null) | undefined;
    readonly hasObject?: ((ref: string) => boolean) | undefined;
    readonly requireVerification: boolean;
  },
): readonly string[] {
  const issues: string[] = [];
  for (const dep of envelope.payload.dependencies) {
    if (reader.readObject !== undefined) {
      let bytes: Uint8Array | null;
      try {
        bytes = reader.readObject(dep.ref);
      } catch {
        bytes = null;
      }
      if (bytes === null || bytes.byteLength === 0) {
        issues.push(`${dep.ref}: dependency bytes are missing or empty`);
        continue;
      }
      const actual = sha256OfBytes(bytes);
      if (actual !== dep.ref) {
        issues.push(`${dep.ref}: dependency bytes hash to ${actual}`);
      }
      continue;
    }
    if (reader.hasObject !== undefined) {
      let present: boolean;
      try {
        present = reader.hasObject(dep.ref);
      } catch {
        present = false;
      }
      if (!present) issues.push(`${dep.ref}: dependency is not present in CAS`);
      continue;
    }
    if (reader.requireVerification) {
      issues.push(`${dep.ref}: no CAS reader is configured to verify dependency bytes`);
    }
  }
  return Object.freeze(issues);
}

export interface LocalAssetLibrary {
  readonly rootDir: string;
  publishPackage(envelope: AnyLibraryPublicationEnvelope): AnyLibraryPublicationEnvelope;
  listCatalog(options?: {
    readonly viewerScope?: LibraryViewerScope;
    readonly kind?: LibraryItemKind | LibraryV2Kind;
    readonly query?: string;
    readonly includeDeprecated?: boolean;
  }): readonly AnyLibraryPublicationEnvelope[];
  getPackage(pin: LibraryItemPin): AnyLibraryPublicationEnvelope | null;
  installPackage(
    pin: LibraryItemPin,
    hostCompatibility: LibraryHostCompatibility,
    viewerScope?: LibraryViewerScope,
    options?: InstallPackageOptions,
  ): AnyLibraryPublicationEnvelope;
  listInstalled(): readonly AnyLibraryPublicationEnvelope[];
  /** The persisted install/activation fact for exactly this pin + scope, if any. */
  getInstallRecord(
    pin: LibraryItemPin,
    viewerScope?: LibraryViewerScope,
  ): LibraryInstallRecord | null;
  /** All persisted install/activation facts (stable `pin@scope` identity). */
  listInstallRecords(options?: ListInstallRecordsOptions): readonly LibraryInstallRecord[];
  materializeLibraryItem(
    input: MaterializeLibraryItemInput,
    viewerScope?: LibraryViewerScope,
  ): MaterializedLibraryPlan;
}

interface CatalogDiskFile {
  readonly entries: readonly AnyLibraryPublicationEnvelope[];
}

interface InstallationsDiskFile {
  readonly records: readonly LibraryInstallRecord[];
}

interface InstallRow {
  readonly pin_key: string;
  readonly scope_key: string;
  readonly id: string;
  readonly version: string;
  readonly digest: string;
  readonly kind: string;
  readonly scope_json: string;
  readonly status: string;
  readonly verification_status: string;
  readonly host_build: string | null;
  readonly failure_reason: string | null;
  readonly installed_at: string;
  readonly updated_at: string;
  readonly source_url: string | null;
  readonly publisher_proof_json: string | null;
  readonly local_proof_json: string | null;
}

/**
 * Local immutable directory-backed Asset Library
 * (`<rootDir>/packages/<id>/<version>/<digest>.json`), with DURABLE install facts
 * in `library_installations` or `<rootDir>/installations.json`.
 */
export function createLocalAssetLibrary(
  rootDir: string,
  options: LocalAssetLibraryOptions = {},
): LocalAssetLibrary {
  const catalogPath = join(rootDir, "catalog.json");
  const installationsPath = join(rootDir, "installations.json");
  const connection = options.connection;
  /** recordKey -> the active (ready/review-pending) envelope. */
  const installed = new Map<string, AnyLibraryPublicationEnvelope>();
  /** recordKey -> persisted install fact. */
  const records = new Map<string, LibraryInstallRecord>();

  function readCatalog(): AnyLibraryPublicationEnvelope[] {
    if (!existsSync(catalogPath)) return [];
    const parsed = JSON.parse(readFileSync(catalogPath, "utf8")) as CatalogDiskFile;
    return Array.isArray(parsed.entries) ? [...parsed.entries] : [];
  }

  function writeJsonAtomic(filePath: string, data: unknown): void {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    renameSync(tmp, filePath);
  }

  function packageFilePath(pin: LibraryItemPin): string {
    const safeDigest = pin.digest.replace(/^sha256:/, "");
    return join(rootDir, "packages", pin.id, pin.version, `${safeDigest}.json`);
  }

  function writeInstallationsFile(): void {
    const sorted = [...records.values()].sort((a, b) =>
      `${a.scopeKey}\u0000${a.pinKey}`.localeCompare(`${b.scopeKey}\u0000${b.pinKey}`),
    );
    writeJsonAtomic(installationsPath, { records: sorted } satisfies InstallationsDiskFile);
  }

  function readPersistedRecords(): LibraryInstallRecord[] {
    if (connection !== undefined) {
      const rows = connection.db
        .prepare(
          "SELECT pin_key, scope_key, id, version, digest, kind, scope_json, status, " +
            "verification_status, host_build, failure_reason, installed_at, updated_at, " +
            "source_url, publisher_proof_json, local_proof_json FROM library_installations",
        )
        .all() as unknown as InstallRow[];
      return rows.map((row) => {
        const publisherProof = row.publisher_proof_json;
        const localProof = row.local_proof_json;
        return {
          pinKey: row.pin_key,
          scopeKey: row.scope_key,
          pin: { id: row.id, version: row.version, digest: row.digest },
          kind: row.kind as LibraryItemKind | LibraryV2Kind,
          scope: JSON.parse(row.scope_json) as LibraryScope,
          status: row.status as LibraryInstallStatus,
          verificationStatus: row.verification_status as LibraryVerificationStatus,
          ...(row.host_build !== null ? { hostBuild: row.host_build } : {}),
          ...(row.failure_reason !== null ? { failureReason: row.failure_reason } : {}),
          installedAt: row.installed_at,
          updatedAt: row.updated_at,
          ...(row.source_url !== null ? { sourceUrl: row.source_url } : {}),
          ...(publisherProof !== null
            ? { publisherProof: JSON.parse(publisherProof) as LibraryVisualQaProof }
            : {}),
          ...(localProof !== null
            ? { localProof: JSON.parse(localProof) as LibraryLocalProof }
            : {}),
        } satisfies LibraryInstallRecord;
      });
    }
    if (!existsSync(installationsPath)) return [];
    const parsed = JSON.parse(readFileSync(installationsPath, "utf8")) as InstallationsDiskFile;
    return Array.isArray(parsed.records) ? [...parsed.records] : [];
  }

  function persistRecord(record: LibraryInstallRecord): void {
    records.set(recordKey(record.scopeKey, record.pinKey), record);
    if (connection !== undefined) {
      connection.db
        .prepare(
          "INSERT INTO library_installations (" +
            "pin_key, scope_key, id, version, digest, kind, scope_json, status, " +
            "verification_status, host_build, failure_reason, installed_at, updated_at, " +
            "source_url, publisher_proof_json, local_proof_json" +
            ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(pin_key, scope_key) DO UPDATE SET " +
            "id = excluded.id, version = excluded.version, digest = excluded.digest, " +
            "kind = excluded.kind, scope_json = excluded.scope_json, status = excluded.status, " +
            "verification_status = excluded.verification_status, host_build = excluded.host_build, " +
            "failure_reason = excluded.failure_reason, installed_at = excluded.installed_at, " +
            "updated_at = excluded.updated_at, source_url = excluded.source_url, " +
            "publisher_proof_json = excluded.publisher_proof_json, " +
            "local_proof_json = excluded.local_proof_json",
        )
        .run(
          record.pinKey,
          record.scopeKey,
          record.pin.id,
          record.pin.version,
          record.pin.digest,
          record.kind,
          JSON.stringify(record.scope),
          record.status,
          record.verificationStatus,
          record.hostBuild ?? null,
          record.failureReason ?? null,
          record.installedAt,
          record.updatedAt,
          record.sourceUrl ?? null,
          record.publisherProof !== undefined ? JSON.stringify(record.publisherProof) : null,
          record.localProof !== undefined ? JSON.stringify(record.localProof) : null,
        );
      return;
    }
    writeInstallationsFile();
  }

  function publishPackage(envelope: AnyLibraryPublicationEnvelope): AnyLibraryPublicationEnvelope {
    assertEnvelopeValid(envelope);
    const entries = readCatalog();

    // Check immutability: same id+version+digest -> idempotent; same id+version+different digest -> refuse
    const sameVersion = entries.find(
      (e) => e.pin.id === envelope.pin.id && e.pin.version === envelope.pin.version,
    );
    if (sameVersion !== undefined) {
      if (sameVersion.pin.digest === envelope.pin.digest) {
        return sameVersion;
      }
      throw new LibraryError(
        "LIBRARY_VERSION_CONFLICT",
        `Package ${envelope.pin.id}@${envelope.pin.version} already exists with digest ${sameVersion.pin.digest}; immutable versions cannot be overwritten.`,
      );
    }

    writeJsonAtomic(packageFilePath(envelope.pin), envelope);
    const nextEntries = [...entries, envelope].sort((a, b) =>
      formatLibraryPinKey(a.pin).localeCompare(formatLibraryPinKey(b.pin)),
    );
    writeJsonAtomic(catalogPath, { entries: nextEntries });
    return envelope;
  }

  function listCatalog(
    catalogOptions: {
      readonly viewerScope?: LibraryViewerScope;
      readonly kind?: LibraryItemKind | LibraryV2Kind;
      readonly query?: string;
      readonly includeDeprecated?: boolean;
    } = {},
  ): readonly AnyLibraryPublicationEnvelope[] {
    const viewer = catalogOptions.viewerScope ?? {};
    const q = (catalogOptions.query ?? "").trim().toLowerCase();
    return Object.freeze(
      readCatalog().filter((entry) => {
        if (!isScopeVisibleTo(dependencyScopeOf(entry), viewer)) return false;
        if (catalogOptions.includeDeprecated !== true && entry.deprecated !== undefined)
          return false;
        if (catalogOptions.kind !== undefined && entry.kind !== catalogOptions.kind) return false;
        if (q.length > 0) {
          const hay = [
            entry.pin.id,
            entry.title,
            entry.description,
            ...entry.tags,
            envelopeProvenance(entry).license,
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      }),
    );
  }

  function getPackage(pin: LibraryItemPin): AnyLibraryPublicationEnvelope | null {
    const file = packageFilePath(pin);
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, "utf8")) as AnyLibraryPublicationEnvelope;
  }

  function findVersionConflict(pin: LibraryItemPin): LibraryInstallRecord | undefined {
    for (const record of records.values()) {
      if (
        record.pin.id === pin.id &&
        record.pin.version === pin.version &&
        record.pin.digest !== pin.digest
      ) {
        return record;
      }
    }
    return undefined;
  }

  function buildRecord(input: {
    readonly pin: LibraryItemPin;
    readonly pinKey: string;
    readonly scopeKey: string;
    readonly envelope: AnyLibraryPublicationEnvelope;
    readonly status: LibraryInstallStatus;
    readonly verification: LibraryProofVerificationResult;
    readonly hostCompatibility: LibraryHostCompatibility;
    readonly failureReason?: string;
    readonly previous?: LibraryInstallRecord;
    readonly now: string;
  }): LibraryInstallRecord {
    const localProof: LibraryLocalProof = {
      verified: input.verification.verified,
      status: input.verification.status,
      reason: input.verification.reason,
      ...(input.verification.evidenceRefs !== undefined
        ? { evidenceRefs: input.verification.evidenceRefs }
        : {}),
      ...(input.verification.checks !== undefined ? { checks: input.verification.checks } : {}),
    };
    return {
      pinKey: input.pinKey,
      scopeKey: input.scopeKey,
      pin: input.pin,
      kind: input.envelope.kind,
      scope: dependencyScopeOf(input.envelope),
      status: input.status,
      verificationStatus: input.verification.status,
      ...(input.hostCompatibility.adapterBuild !== undefined
        ? { hostBuild: input.hostCompatibility.adapterBuild }
        : {}),
      ...(input.failureReason !== undefined ? { failureReason: input.failureReason } : {}),
      installedAt: input.previous?.installedAt ?? input.now,
      updatedAt: input.now,
      sourceUrl: envelopeProvenance(input.envelope).sourceUrl,
      ...(input.envelope.proof !== undefined ? { publisherProof: input.envelope.proof } : {}),
      localProof,
    };
  }

  function statusForVerification(
    verification: LibraryProofVerificationResult,
    requireVerifiedProof: boolean,
  ): LibraryInstallStatus {
    if (verification.verified) return "ready";
    if (requireVerifiedProof) return "review-pending";
    return verification.status === "unverified" || verification.status === "invalid"
      ? "review-pending"
      : "ready";
  }

  function installPackage(
    pin: LibraryItemPin,
    hostCompatibility: LibraryHostCompatibility,
    viewerScope: LibraryViewerScope = {},
    installOptions: InstallPackageOptions = {},
  ): AnyLibraryPublicationEnvelope {
    const pinKey = formatLibraryPinKey(pin);

    // Same id@version, different digest: fail closed (RA-11) even before the
    // bytes are looked up, so a conflicting pin cannot silently alias an
    // already-persisted version.
    const conflicted = findVersionConflict(pin);
    const catalogConflict = readCatalog().find(
      (entry) => entry.pin.id === pin.id && entry.pin.version === pin.version,
    );
    if (conflicted !== undefined) {
      throw new LibraryError(
        "LIBRARY_VERSION_CONFLICT",
        `Package ${pin.id}@${pin.version} is already installed with digest ${conflicted.pin.digest}; refusing digest ${pin.digest}.`,
      );
    }
    if (catalogConflict !== undefined && catalogConflict.pin.digest !== pin.digest) {
      throw new LibraryError(
        "LIBRARY_VERSION_CONFLICT",
        `Package ${pin.id}@${pin.version} already exists with digest ${catalogConflict.pin.digest}; immutable versions cannot be overwritten.`,
      );
    }

    const scopeKey = activationScopeKey(viewerScope);
    const key = recordKey(scopeKey, pinKey);
    const previous = records.get(key);
    const alreadyInstalled = installed.get(key);
    const pkg = alreadyInstalled ?? getPackage(pin);
    if (pkg === null) {
      throw new LibraryError("LIBRARY_NOT_FOUND", `Package ${pinKey} not found in library.`);
    }
    if (!isScopeVisibleTo(dependencyScopeOf(pkg), viewerScope)) {
      throw new LibraryError(
        "LIBRARY_SCOPE_VIOLATION",
        `Package ${pinKey} belongs to a different scope and cannot be installed here.`,
      );
    }

    const now = new Date().toISOString();

    // Full preflight verification (digest + proof + scope closure).
    try {
      assertEnvelopeValid(pkg);
    } catch (error) {
      persistRecord(
        buildRecord({
          pin,
          pinKey,
          scopeKey,
          envelope: pkg,
          status: "failed",
          verification: verifyLibraryProof(pkg),
          hostCompatibility,
          failureReason: error instanceof Error ? error.message : String(error),
          now,
          ...(previous !== undefined ? { previous } : {}),
        }),
      );
      installed.delete(key);
      throw error;
    }

    // Re-confirm host compatibility against the CURRENT host on every install
    // read; a restart must not resurrect a stale "ready" fact.
    const compatibility = evaluateLibraryCompatibility(envelopeRequires(pkg), hostCompatibility);
    if (!compatibility.compatible) {
      const failureReason = compatibility.reasons.join("; ");
      persistRecord(
        buildRecord({
          pin,
          pinKey,
          scopeKey,
          envelope: pkg,
          status: "incompatible",
          verification: verifyLibraryProof(pkg, {
            ...(options.readCasObject !== undefined ? { readObject: options.readCasObject } : {}),
          }),
          hostCompatibility,
          failureReason,
          now,
          ...(previous !== undefined ? { previous } : {}),
        }),
      );
      installed.delete(key);
      throw new LibraryError(
        "LIBRARY_INCOMPATIBLE_HOST",
        `Package ${pinKey} is incompatible with this host: ${failureReason}`,
      );
    }

    // Dependency closure: never activate `ready` when required bytes are absent
    // or hash-mismatched (RA-11). Reader precedence: per-call, then library.
    const dependencyReader = {
      readObject: installOptions.readCasObject ?? options.readCasObject,
      hasObject: installOptions.hasCasObject ?? options.hasCasObject,
      requireVerification: installOptions.verifyDependencies === true,
    };
    const missingDependencies = dependencyIssues(pkg, dependencyReader);
    const verification = verifyLibraryProof(pkg, {
      ...(dependencyReader.readObject !== undefined
        ? { readObject: dependencyReader.readObject }
        : {}),
    });
    if (missingDependencies.length > 0) {
      const failureReason = missingDependencies.join("; ");
      persistRecord(
        buildRecord({
          pin,
          pinKey,
          scopeKey,
          envelope: pkg,
          status: "missing-dependency",
          verification,
          hostCompatibility,
          failureReason,
          now,
          ...(previous !== undefined ? { previous } : {}),
        }),
      );
      installed.delete(key);
      throw new LibraryError(
        "LIBRARY_MISSING_DEPENDENCY",
        `Package ${pinKey} cannot be activated because its dependency closure is incomplete: ${failureReason}`,
      );
    }

    const status = statusForVerification(
      verification,
      installOptions.requireVerifiedProof === true,
    );
    persistRecord(
      buildRecord({
        pin,
        pinKey,
        scopeKey,
        envelope: pkg,
        status,
        verification,
        hostCompatibility,
        ...(status === "review-pending" ? { failureReason: verification.reason } : {}),
        now,
        ...(previous !== undefined ? { previous } : {}),
      }),
    );
    if (status === "ready" || status === "review-pending") {
      installed.set(key, pkg);
    } else {
      installed.delete(key);
    }
    return pkg;
  }

  function listInstalled(): readonly AnyLibraryPublicationEnvelope[] {
    const byPin = new Map<string, AnyLibraryPublicationEnvelope>();
    for (const envelope of installed.values()) {
      byPin.set(formatLibraryPinKey(envelope.pin), envelope);
    }
    return Object.freeze([...byPin.values()]);
  }

  function getInstallRecord(
    pin: LibraryItemPin,
    viewerScope?: LibraryViewerScope,
  ): LibraryInstallRecord | null {
    const pinKey = formatLibraryPinKey(pin);
    if (viewerScope !== undefined) {
      return records.get(recordKey(activationScopeKey(viewerScope), pinKey)) ?? null;
    }
    const globalKey = recordKey("global", pinKey);
    const globalRecord = records.get(globalKey);
    if (globalRecord !== undefined) return globalRecord;
    for (const record of records.values()) {
      if (record.pinKey === pinKey) return record;
    }
    return null;
  }

  function listInstallRecords(
    listOptions: ListInstallRecordsOptions = {},
  ): readonly LibraryInstallRecord[] {
    const pinKey = listOptions.pin !== undefined ? formatLibraryPinKey(listOptions.pin) : undefined;
    const scopeKey =
      listOptions.viewerScope !== undefined
        ? activationScopeKey(listOptions.viewerScope)
        : undefined;
    return Object.freeze(
      [...records.values()].filter((record) => {
        if (scopeKey !== undefined && record.scopeKey !== scopeKey) return false;
        if (pinKey !== undefined && record.pinKey !== pinKey) return false;
        if (listOptions.status !== undefined && record.status !== listOptions.status) return false;
        return true;
      }),
    );
  }

  /**
   * Restart recovery (RA-09): reload every persisted fact, re-read the package
   * bytes, and re-evaluate host compatibility + dependency availability against
   * the CURRENT environment. Only records that still pass are kept active; a
   * downgraded record is persisted so the ghost `ready` disappears durably.
   */
  function recoverInstallations(): void {
    const reader = {
      readObject: options.readCasObject,
      hasObject: options.hasCasObject,
      requireVerification:
        options.readCasObject !== undefined || options.hasCasObject !== undefined,
    };
    for (const persisted of readPersistedRecords()) {
      let status: LibraryInstallStatus = persisted.status;
      let failureReason = persisted.failureReason;
      const key = recordKey(persisted.scopeKey, persisted.pinKey);
      const pkg = getPackage(persisted.pin);

      if (pkg === null) {
        status = "failed";
        failureReason = "package bytes are missing from the local package store";
      } else {
        try {
          assertEnvelopeValid(pkg);
        } catch (error) {
          status = "failed";
          failureReason = error instanceof Error ? error.message : String(error);
        }
        if (status !== "failed" && options.hostCompatibility !== undefined) {
          const compatibility = evaluateLibraryCompatibility(
            envelopeRequires(pkg),
            options.hostCompatibility,
          );
          if (!compatibility.compatible) {
            status = "incompatible";
            failureReason = compatibility.reasons.join("; ");
          }
        }
        if (status !== "failed" && status !== "incompatible") {
          const missing = dependencyIssues(pkg, reader);
          if (missing.length > 0) {
            status = "missing-dependency";
            failureReason = missing.join("; ");
          }
        }
      }

      const verification =
        pkg !== null
          ? verifyLibraryProof(pkg, {
              ...(options.readCasObject !== undefined ? { readObject: options.readCasObject } : {}),
            })
          : undefined;
      const next: LibraryInstallRecord = {
        ...persisted,
        status,
        verificationStatus: verification?.status ?? persisted.verificationStatus,
        ...(failureReason !== undefined ? { failureReason } : {}),
        ...(verification !== undefined
          ? {
              localProof: {
                verified: verification.verified,
                status: verification.status,
                reason: verification.reason,
                ...(verification.evidenceRefs !== undefined
                  ? { evidenceRefs: verification.evidenceRefs }
                  : {}),
                ...(verification.checks !== undefined ? { checks: verification.checks } : {}),
              } satisfies LibraryLocalProof,
            }
          : {}),
      };
      if (failureReason === undefined && persisted.failureReason !== undefined) {
        delete (next as { failureReason?: string }).failureReason;
      }

      const changed =
        next.status !== persisted.status ||
        next.verificationStatus !== persisted.verificationStatus ||
        next.failureReason !== persisted.failureReason;
      const stored = changed ? { ...next, updatedAt: new Date().toISOString() } : next;
      if (changed) persistRecord(stored);
      else records.set(key, stored);

      if (pkg !== null && (status === "ready" || status === "review-pending")) {
        installed.set(key, pkg);
      } else {
        installed.delete(key);
      }
    }
  }

  function findReadyRecordVisibleTo(
    pin: LibraryItemPin,
    viewerScope: LibraryViewerScope,
  ): LibraryInstallRecord | undefined {
    const pinKey = formatLibraryPinKey(pin);
    for (const record of records.values()) {
      if (record.pinKey !== pinKey || record.status !== "ready") continue;
      if (isScopeVisibleTo(record.scope, viewerScope)) return record;
    }
    return undefined;
  }

  function materializeLibraryItem(
    input: MaterializeLibraryItemInput,
    viewerScope?: LibraryViewerScope,
  ): MaterializedLibraryPlan {
    if (!input.projectId || !input.targetShotId || !input.expectedHeadRevisionId) {
      throw new LibraryError(
        "LIBRARY_INVALID_INPUT",
        "projectId, targetShotId, and expectedHeadRevisionId are required.",
      );
    }
    const key = formatLibraryPinKey(input.itemPin);
    const effectiveScope: LibraryViewerScope = viewerScope ?? { projectId: input.projectId };
    const record = findReadyRecordVisibleTo(input.itemPin, effectiveScope);
    if (record === undefined) {
      throw new LibraryError(
        "LIBRARY_NOT_FOUND",
        `Package ${key} must be installed and ready before materialization.`,
      );
    }
    const pkg = installed.get(recordKey(record.scopeKey, record.pinKey));
    if (pkg === undefined) {
      throw new LibraryError(
        "LIBRARY_NOT_FOUND",
        `Package ${key} has no active installation record.`,
      );
    }
    // S2: one pure planner handles V1 and V2 (recipe/style-pack/media). It never
    // touches the project/DB/CAS; S4 applies the returned plan atomically.
    return planLibraryMaterialization(pkg, input);
  }

  // RA-09: rebuild persisted install facts before exposing the library.
  recoverInstallations();

  return {
    rootDir,
    publishPackage,
    listCatalog,
    getPackage,
    installPackage,
    listInstalled,
    getInstallRecord,
    listInstallRecords,
    materializeLibraryItem,
  };
}

/** The scope a package declared (V1 `scope`, V2 `payload.declaredScope`). */
export function libraryPackageScope(envelope: AnyLibraryPublicationEnvelope): LibraryScope {
  return dependencyScopeOf(envelope);
}
