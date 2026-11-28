// S3 (VM-REQ-RUNTIME-ASSET-SEPARATION-001) — the single shared remote Library
// installer/synchronizer (RA-10).
//
// The remote index is an immutable snapshot of `{id, version, digest}` pins. A
// downloaded envelope is accepted only when its own pin matches that index pin
// EXACTLY, its payload still hashes to its own pin digest, and the store's
// validators agree. Publisher metadata is preserved verbatim:
//
//   * `scope` is never rewritten to `global`;
//   * `requires` is never rewritten to a fixed adapter/rig set;
//   * `provenance` and `proof` are never replaced — in particular the installer
//     never fabricates `passed: true`.
//
// A package whose proof does not really verify (legacy boolean, declaration,
// missing/tampered evidence) activates as `review-pending`; it is NOT `ready`.
// Dependency bytes are re-read and re-hashed; an incomplete closure activates as
// `missing-dependency` and never leaves a ghost `ready`.

import { validateVcgComponentParams } from "../frame-component/index.js";
import {
  LibraryError,
  type LibraryHostCompatibility,
  type LibraryItemPin,
  type LibraryViewerScope,
} from "./contract.js";
import { computeLibraryPayloadDigest, formatLibraryPinKey } from "./digest.js";
import { adaptExternalV2Package } from "./v2-package-adapter.js";
import { isLibraryEnvelopeV1, isLibraryEnvelopeV2 } from "./validation.js";
import type { AnyLibraryPublicationEnvelope, LibraryScope } from "./contract.js";
import type { LocalAssetLibrary } from "./store.js";
import { isUnknownLicense } from "@motion/verifier";

export interface RemoteLibraryIndexEntry {
  readonly pin?: string;
  readonly id?: string;
  readonly version?: string;
  readonly digest?: string;
  readonly category?: string;
  readonly kind?: string;
  readonly rawUrl?: string;
  readonly path?: string;
  /** Repository-root-relative mirror of `path` (inspection tooling only). */
  readonly repoPath?: string;
}

export interface SyncRemoteLibraryOptions {
  readonly library: LocalAssetLibrary;
  readonly indexUrl: string;
  readonly projectId: string;
  /** The immutable viewer scope used for activation facts. */
  readonly viewerScope?: LibraryViewerScope;
  readonly category?: string;
  readonly limit?: number;
  readonly hostCompatibility: LibraryHostCompatibility;
  readonly fetch: (
    input: string,
    init?: { readonly headers?: Record<string, string> },
  ) => Promise<{
    readonly ok: boolean;
    readonly status: number;
    json(): Promise<unknown>;
  }>;
  /** Reads CAS bytes for dependency closure and proof evidence (RA-10/RA-12). */
  readonly readObject?: (ref: string) => Uint8Array | null;
  readonly hasCasObject?: (ref: string) => boolean;
  readonly onInstalled?: (envelope: AnyLibraryPublicationEnvelope) => void;
}

export interface SyncRemoteLibraryError {
  readonly id: string;
  readonly error: string;
  /** `missing-dependency` is counted separately from hard failures (RA-10). */
  readonly code?: "missing-dependency";
}

export interface SyncRemoteLibraryResult {
  readonly indexUrl: string;
  readonly totalRemote: number;
  readonly matchedCount: number;
  /** Fetched + identity-verified + published locally. */
  readonly downloadedCount: number;
  /** Activated (ready + review-pending); never includes missing-dependency. */
  readonly syncedCount: number;
  readonly readyCount: number;
  readonly reviewPendingCount: number;
  readonly missingDependencyCount: number;
  readonly skippedAlreadyInstalled: number;
  /** Hard failures only (network/identity/validation). */
  readonly failedCount: number;
  readonly errors: readonly SyncRemoteLibraryError[];
}

const USER_AGENT = "video-master-remote-sync/2.0";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePinString(pin: string): LibraryItemPin | null {
  const parts = pin.split("@");
  if (parts.length !== 3) return null;
  const [id, version, digest] = parts;
  if (id === undefined || version === undefined || digest === undefined) return null;
  if (id.length === 0 || version.length === 0 || !/^sha256:[0-9a-f]{64}$/.test(digest)) return null;
  return { id, version, digest };
}

function isLibraryScope(value: unknown): value is LibraryScope {
  if (!isRecord(value)) return false;
  if (value["kind"] === "global") return true;
  if (value["kind"] === "workspace") return typeof value["workspaceId"] === "string";
  if (value["kind"] === "project") return typeof value["projectId"] === "string";
  return false;
}

/**
 * Resolve the index entry's expected identity. Both the explicit fields and the
 * `pin` string may be present, but they must agree; anything else is rejected
 * rather than silently preferring one.
 */
function resolveIndexIdentity(entry: RemoteLibraryIndexEntry): LibraryItemPin {
  const fromFields =
    typeof entry.id === "string" &&
    entry.id.length > 0 &&
    typeof entry.version === "string" &&
    entry.version.length > 0 &&
    typeof entry.digest === "string"
      ? { id: entry.id, version: entry.version, digest: entry.digest }
      : undefined;
  const fromPin = typeof entry.pin === "string" ? parsePinString(entry.pin) : null;
  if (fromFields !== undefined && fromPin !== null) {
    if (
      fromFields.id !== fromPin.id ||
      fromFields.version !== fromPin.version ||
      fromFields.digest !== fromPin.digest
    ) {
      throw new Error(
        `index entry pin ${entry.pin} disagrees with its id/version/digest fields ${formatLibraryPinKey(fromFields)}`,
      );
    }
  }
  const identity = fromFields ?? fromPin;
  if (identity === null || identity === undefined) {
    throw new Error("index entry is missing a complete id/version/digest pin");
  }
  if (!/^sha256:[0-9a-f]{64}$/.test(identity.digest)) {
    throw new Error(`index entry digest is not a sha256 content address: ${identity.digest}`);
  }
  return identity;
}

/**
 * Resolve the package URL for one index entry.
 *
 * A relative `path` is resolved against the index URL so both layouts work:
 *   * `../packages/...` from `catalog/v2-index.json` / `catalog/index.json`,
 *   * `packages/...` from the repository-root `index.json`.
 *
 * The resolver is fail-closed: a non-HTTPS `rawUrl`, an absolute/URL `path`, a
 * `path` containing backslashes, NUL bytes or percent-encoded dots/separators,
 * or a `path` whose normalized URL climbs above the index repository root is
 * refused. All three traversal spellings (`%2e%2e/%2e%2e/etc/passwd`,
 * `..\..\etc/passwd`, `\etc/passwd`) are rejected before any fetch happens.
 */
function packageUrlOf(entry: RemoteLibraryIndexEntry, baseIndexUrl: URL): string {
  if (typeof entry.rawUrl === "string" && entry.rawUrl.length > 0) {
    if (!/^https:\/\//i.test(entry.rawUrl)) {
      throw new Error("rawUrl must be an absolute HTTPS URL");
    }
    return entry.rawUrl;
  }
  const path = entry.path;
  if (typeof path !== "string" || path.length === 0) {
    throw new Error("missing HTTPS rawUrl/path");
  }
  // Backslashes are treated as separators by the WHATWG URL parser for special
  // schemes, so `..\..\etc/passwd` and `\etc/passwd` would otherwise resolve
  // off the repository. NUL bytes are never legitimate in a URL path.
  if (path.includes("\\")) {
    throw new Error(`package path must not contain backslashes: ${JSON.stringify(path)}`);
  }
  if (path.includes("\0")) {
    throw new Error(`package path must not contain NUL bytes: ${JSON.stringify(path)}`);
  }
  if (path.startsWith("/") || path.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(path)) {
    throw new Error(`package path must be relative to the index: ${JSON.stringify(path)}`);
  }
  // `new URL` percent-decodes dot segments before normalization, so
  // `%2e%2e/%2e%2e/etc/passwd` resolves to `/etc/passwd` even though the raw
  // segment walk below never sees a literal `..`. Encoded separators are
  // equally ambiguous. Refuse both forms outright.
  if (/%(?:2e|2f|5c)/i.test(path)) {
    throw new Error(
      `package path must not use percent-encoded dots or separators: ${JSON.stringify(path)}`,
    );
  }

  const resolved = new URL(path, baseIndexUrl);
  if (resolved.origin !== baseIndexUrl.origin) {
    throw new Error(`package path escapes the index origin: ${JSON.stringify(path)}`);
  }

  // Depth of the index directory below the repository root. `catalog/index.json`
  // lives one level below the repo root; a root `index.json` is the repo root.
  const dirSegments = baseIndexUrl.pathname.split("/").filter((segment) => segment.length > 0);
  dirSegments.pop(); // file name
  const repoRootDepth =
    dirSegments[dirSegments.length - 1] === "catalog" ? dirSegments.length - 1 : dirSegments.length;

  // Verify the NORMALIZED pathname against the repository-root prefix. `new URL`
  // has already collapsed dot segments (including percent-encoded ones), so
  // this catches traversal the raw segment walk below cannot see.
  const repoRootPrefix =
    repoRootDepth === 0 ? "/" : "/" + dirSegments.slice(0, repoRootDepth).join("/") + "/";
  if (!resolved.pathname.startsWith(repoRootPrefix)) {
    throw new Error(`package path escapes the index repository root: ${JSON.stringify(path)}`);
  }

  // Defense in depth: the raw segment walk also refuses `..` climbing above the
  // repository root even when a runtime leaves the normalized pathname intact.
  let depth = dirSegments.length - repoRootDepth;
  for (const segment of path.split("/")) {
    if (segment === "..") {
      depth -= 1;
      if (depth < 0) {
        throw new Error(`package path escapes the index repository root: ${JSON.stringify(path)}`);
      }
    } else if (segment.length > 0 && segment !== ".") {
      depth += 1;
    }
  }
  return resolved.toString();
}

function publisherLicense(raw: Record<string, unknown>): string | null {
  const provenance = raw["provenance"];
  if (isRecord(provenance) && typeof provenance["license"] === "string") {
    return provenance["license"];
  }
  const payload = raw["payload"];
  if (isRecord(payload)) {
    const payloadProvenance = payload["provenance"];
    if (isRecord(payloadProvenance) && typeof payloadProvenance["license"] === "string") {
      return payloadProvenance["license"];
    }
  }
  return null;
}

/**
 * Check that the downloaded envelope still carries the publisher's metadata
 * verbatim. Missing metadata is rejected; it is never fabricated locally.
 */
function assertPublisherMetadata(raw: Record<string, unknown>): void {
  if (isLibraryEnvelopeV2(raw)) {
    // V2 keeps the immutable facts inside `payload`; mirrors are optional but
    // must match (the store's strict validator checks that).
    if (!isRecord(raw["payload"])) throw new Error("V2 envelope is missing payload");
    return;
  }
  if (!isLibraryEnvelopeV1(raw)) {
    throw new Error("unknown library payload schemaVersion; expected 1 or 2");
  }
  if (!isRecord(raw["provenance"])) {
    throw new Error("publisher provenance is missing; refusing to invent it");
  }
  if (!isLibraryScope(raw["scope"])) {
    throw new Error("publisher scope is missing or invalid; refusing to rewrite it as global");
  }
  if (!isRecord(raw["requires"])) {
    throw new Error("publisher requires is missing; refusing to rewrite it");
  }
  if (!isRecord(raw["proof"])) {
    throw new Error("publisher proof is missing; refusing to fabricate passed: true");
  }
}

/**
 * Synchronize one immutable remote index snapshot through the shared Core
 * library/installer service. The function is honest by construction: it reports
 * downloaded, activated, ready, review-pending, missing-dependency, skipped and
 * failed counts separately.
 */
export async function syncRemoteLibraryFromIndex(
  options: SyncRemoteLibraryOptions,
): Promise<SyncRemoteLibraryResult> {
  const viewerScope: LibraryViewerScope = options.viewerScope ?? {
    projectId: options.projectId,
  };
  const indexResponse = await options.fetch(options.indexUrl, {
    headers: { "User-Agent": USER_AGENT },
  });
  if (!indexResponse.ok) {
    throw new Error(
      `Failed to fetch remote library index (${indexResponse.status}) from ${options.indexUrl}`,
    );
  }
  const indexData = await indexResponse.json();
  const allItems: unknown =
    isRecord(indexData) && Array.isArray(indexData["items"])
      ? indexData["items"]
      : isRecord(indexData) && Array.isArray(indexData["packages"])
        ? indexData["packages"]
        : [];
  const items = (allItems as readonly RemoteLibraryIndexEntry[]).filter(
    (item) => options.category === undefined || item.category === options.category,
  );
  const selected = options.limit !== undefined ? items.slice(0, options.limit) : items;
  const baseIndexUrl = new URL(options.indexUrl);

  let downloadedCount = 0;
  let syncedCount = 0;
  let readyCount = 0;
  let reviewPendingCount = 0;
  let missingDependencyCount = 0;
  let skippedAlreadyInstalled = 0;
  const errors: SyncRemoteLibraryError[] = [];

  for (const entry of selected) {
    const entryId = entry.id ?? entry.pin ?? "unknown";
    let indexPin: LibraryItemPin;
    try {
      indexPin = resolveIndexIdentity(entry);
    } catch (error) {
      errors.push({ id: entryId, error: error instanceof Error ? error.message : String(error) });
      continue;
    }

    // Exact-pin activation is per scope: an already active record for this
    // scope is skipped. A failed/missing record is retried instead.
    const existing = options.library.getInstallRecord(indexPin, viewerScope);
    if (
      existing !== null &&
      (existing.status === "ready" || existing.status === "review-pending")
    ) {
      skippedAlreadyInstalled += 1;
      continue;
    }

    try {
      const pkgResponse = await options.fetch(packageUrlOf(entry, baseIndexUrl), {
        headers: { "User-Agent": USER_AGENT },
      });
      if (!pkgResponse.ok) {
        throw new Error(`HTTP ${pkgResponse.status} fetching package`);
      }
      const raw = await pkgResponse.json();
      if (!isRecord(raw)) throw new Error("package response is not a JSON object");
      assertPublisherMetadata(raw);

      const license = publisherLicense(raw);
      if (isUnknownLicense(license)) {
        throw new Error(`rejected unknown/unlicensed asset (${String(license)})`);
      }

      const rawPin = raw["pin"];
      if (!isRecord(rawPin)) throw new Error("package envelope has no pin");
      if (
        typeof rawPin["id"] !== "string" ||
        typeof rawPin["version"] !== "string" ||
        typeof rawPin["digest"] !== "string"
      ) {
        throw new Error("package envelope pin must have string id/version/digest");
      }
      const packagePin: LibraryItemPin = {
        id: rawPin["id"],
        version: rawPin["version"],
        digest: rawPin["digest"],
      };

      // RA-10 item 1: the downloaded envelope's complete identity must match the
      // index pin. A valid self-digest does NOT make a different pin acceptable.
      if (
        packagePin.id !== indexPin.id ||
        packagePin.version !== indexPin.version ||
        packagePin.digest !== indexPin.digest
      ) {
        throw new Error(
          `index/package identity mismatch: index pin ${formatLibraryPinKey(indexPin)} != package pin ${formatLibraryPinKey(packagePin)}`,
        );
      }

      // V2 packages may use the richer `video-master-assets` envelope shape.
      // The strict adapter validates the closed schema, cross-checks every
      // duplicated fact, re-verifies the payload digest and returns the
      // canonical envelope WITHOUT rewriting the immutable payload.
      let envelope: AnyLibraryPublicationEnvelope;
      if (isLibraryEnvelopeV2(raw)) {
        const adapted = adaptExternalV2Package(raw);
        if (
          adapted.envelope.pin.id !== indexPin.id ||
          adapted.envelope.pin.version !== indexPin.version ||
          adapted.envelope.pin.digest !== indexPin.digest
        ) {
          throw new Error(
            `adapted V2 package pin ${formatLibraryPinKey(adapted.envelope.pin)} != index pin ${formatLibraryPinKey(indexPin)}`,
          );
        }
        envelope = adapted.envelope;
      } else {
        const payload = raw["payload"];
        const computedDigest = computeLibraryPayloadDigest(payload);
        if (computedDigest !== packagePin.digest) {
          throw new Error(
            `package self-digest mismatch (pin ${packagePin.digest}, computed ${computedDigest})`,
          );
        }

        // Preserve the pre-S3 schema gate for the built-in vector capability:
        // structurally valid bytes are not enough if the live component would
        // reject the params.
        if (isLibraryEnvelopeV1(raw) && raw.payload.capabilityId === "vcg.vector.scene") {
          const validation = validateVcgComponentParams(
            "vcg.vector.scene",
            raw.payload.defaultParams,
          );
          if (!validation.valid) {
            throw new Error(
              `vcg.vector.scene validation failed: ${validation.issues
                .map((issue) => issue.message)
                .join("; ")}`,
            );
          }
        }
        envelope = raw as unknown as AnyLibraryPublicationEnvelope;
      }

      // Reuse the store's strict validators (V1 frozen semantics / V2 closed
      // schema). Metadata is preserved: the validated envelope is published.
      if (options.library.getPackage(packagePin) === null) {
        options.library.publishPackage(envelope);
      }
      downloadedCount += 1;

      try {
        const installed = options.library.installPackage(
          packagePin,
          options.hostCompatibility,
          viewerScope,
          {
            requireVerifiedProof: true,
            verifyDependencies: true,
            ...(options.readObject !== undefined ? { readCasObject: options.readObject } : {}),
            ...(options.hasCasObject !== undefined ? { hasCasObject: options.hasCasObject } : {}),
          },
        );
        const record = options.library.getInstallRecord(packagePin, viewerScope);
        if (record?.status === "ready") {
          readyCount += 1;
          syncedCount += 1;
        } else if (record?.status === "review-pending") {
          reviewPendingCount += 1;
          syncedCount += 1;
        }
        options.onInstalled?.(installed);
      } catch (error) {
        if (error instanceof LibraryError && error.code === "LIBRARY_MISSING_DEPENDENCY") {
          missingDependencyCount += 1;
          errors.push({ id: entryId, error: error.message, code: "missing-dependency" });
          continue;
        }
        throw error;
      }
    } catch (error) {
      errors.push({ id: entryId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return {
    indexUrl: options.indexUrl,
    totalRemote: (allItems as readonly unknown[]).length,
    matchedCount: selected.length,
    downloadedCount,
    syncedCount,
    readyCount,
    reviewPendingCount,
    missingDependencyCount,
    skippedAlreadyInstalled,
    failedCount: errors.filter((error) => error.code !== "missing-dependency").length,
    errors: Object.freeze(errors.slice(0, 25)),
  };
}
