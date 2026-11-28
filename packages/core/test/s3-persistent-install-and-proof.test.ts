// S3 (VM-REQ-RUNTIME-ASSET-SEPARATION-001) — persistent install/activation
// facts (RA-09, RA-11) and real proof verification (RA-12).
//
// These tests exercise the durable store with the SQLite `library_installations`
// table and with the atomic `installations.json` fallback. The focus is honest
// state: multi-version coexistence, project/workspace/global isolation, restart
// re-evaluation, idempotency, fail-closed version conflicts, dependency closure,
// and proof verification that only passes on real readable evidence bytes.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  LibraryError,
  computeLibraryPayloadDigest,
  createLocalAssetLibrary,
  formatLibraryPinKey,
  verifyLibraryProof,
  type LibraryDependencyRef,
  type LibraryHostCompatibility,
  type LibraryItemPin,
  type LibraryPackagePayload,
  type LibraryPayloadV2,
  type LibraryProvenance,
  type LibraryPublicationEnvelope,
  type LibraryPublicationEnvelopeV2,
  type LibraryScope,
  type RecipeContent,
} from "../src/library/index.js";
import { openProjectStore, runMigrations } from "@motion/project-store";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const COMPATIBLE_HOST: LibraryHostCompatibility = {
  adapters: ["remotion"],
  rigFamilies: ["vm-humanoid-v1"],
  adapterBuild: "1.4.0",
};

const PROVENANCE: LibraryProvenance = {
  sourceUrl: "https://example.com/video-master-assets",
  upstreamRef: "s3abc1234",
  license: "MIT",
  attribution: "Video Master S3 test assets",
};

function casRefOf(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function dependency(ref: string): LibraryDependencyRef {
  return { ref, scope: { kind: "global" }, role: "image", license: "CC0-1.0" };
}

function makeV1Envelope(input: {
  readonly id: string;
  readonly version: string;
  readonly scope?: LibraryScope;
  readonly dependencies?: readonly LibraryDependencyRef[];
  readonly action?: string;
  readonly proof?: LibraryPublicationEnvelope["proof"];
}): LibraryPublicationEnvelope {
  const payload: LibraryPackagePayload = {
    schemaVersion: 1,
    capabilityId: "vcg.character.rig",
    defaultParams: {
      width: 1280,
      height: 720,
      action: input.action ?? "explain",
      look: "presenter-slate",
    },
    dependencies: input.dependencies ?? [],
  };
  const digest = computeLibraryPayloadDigest(payload);
  return {
    pin: { id: input.id, version: input.version, digest },
    kind: "character",
    title: `${input.id}@${input.version}`,
    description: "S3 test package",
    tags: ["s3"],
    scope: input.scope ?? { kind: "global" },
    provenance: PROVENANCE,
    requires: { adapterId: "remotion", rigFamily: "vm-humanoid-v1" },
    payload,
    proof:
      input.proof ??
      ({
        candidateDigest: digest,
        passed: true,
        checks: ["legacy-boolean-proof"],
        verifiedAt: "2026-11-28T00:00:00.000Z",
      } satisfies LibraryPublicationEnvelope["proof"]),
  };
}

function makeV2RecipePayload(headline = "S3"): LibraryPayloadV2 {
  const content: RecipeContent = {
    kind: "recipe",
    instances: [
      {
        instanceId: "headline",
        capabilityId: "vcg.type.kinetic",
        params: { width: 1280, height: 720, headline },
      },
    ],
  };
  return {
    schemaVersion: 2,
    kind: "recipe",
    requires: { adapterId: "remotion", schemaVersion: 2 },
    dependencies: [],
    parameters: [],
    content,
    provenance: PROVENANCE,
    declaredScope: { kind: "global" },
  };
}

function makeV2Envelope(
  payload: LibraryPayloadV2,
  proof?: LibraryVisualQaProofLike,
  id = `s3.${payload.kind}`,
  version = "1.0.0",
): LibraryPublicationEnvelopeV2 {
  const digest = computeLibraryPayloadDigest(payload);
  return {
    pin: { id, version, digest },
    kind: payload.kind,
    title: `S3 ${payload.kind}`,
    description: "S3 V2 test package",
    tags: ["s3", payload.kind],
    payload,
    ...(proof !== undefined ? { proof: proof as LibraryPublicationEnvelopeV2["proof"] } : {}),
  };
}

type LibraryVisualQaProofLike = NonNullable<LibraryPublicationEnvelopeV2["proof"]>;

function contractKey(pin: LibraryItemPin): string {
  return formatLibraryPinKey(pin);
}

describe("S3 RA-09/RA-11 — persistent installation lifecycle", () => {
  it("keeps multiple versions and project/workspace/global scopes isolated", () => {
    const library = createLocalAssetLibrary(makeTempDir("vm-s3-scope-"), {
      hostCompatibility: COMPATIBLE_HOST,
    });

    const v1 = makeV1Envelope({ id: "presenter", version: "1.0.0", action: "wave" });
    const v11 = makeV1Envelope({ id: "presenter", version: "1.1.0", action: "point" });
    library.publishPackage(v1);
    library.publishPackage(v11);
    library.installPackage(v1.pin, COMPATIBLE_HOST);
    library.installPackage(v11.pin, COMPATIBLE_HOST);

    expect(library.listInstalled()).toHaveLength(2);
    expect(library.getInstallRecord(v1.pin)?.status).toBe("ready");
    expect(library.getInstallRecord(v11.pin)?.status).toBe("ready");

    // Project-private package: visible/installed only for its project.
    const privatePkg = makeV1Envelope({
      id: "presenter-private",
      version: "1.0.0",
      scope: { kind: "project", projectId: "proj-A" },
    });
    library.publishPackage(privatePkg);
    expect(() =>
      library.installPackage(privatePkg.pin, COMPATIBLE_HOST, { projectId: "proj-B" }),
    ).toThrow(LibraryError);
    library.installPackage(privatePkg.pin, COMPATIBLE_HOST, { projectId: "proj-A" });
    expect(library.getInstallRecord(privatePkg.pin, { projectId: "proj-A" })?.status).toBe("ready");
    expect(library.getInstallRecord(privatePkg.pin, { projectId: "proj-B" })).toBeNull();

    // Workspace package: only its workspace can activate it.
    const workspacePkg = makeV1Envelope({
      id: "presenter-workspace",
      version: "1.0.0",
      scope: { kind: "workspace", workspaceId: "ws-1" },
    });
    library.publishPackage(workspacePkg);
    expect(() =>
      library.installPackage(workspacePkg.pin, COMPATIBLE_HOST, { workspaceId: "ws-2" }),
    ).toThrow(LibraryError);
    library.installPackage(workspacePkg.pin, COMPATIBLE_HOST, { workspaceId: "ws-1" });
    expect(library.getInstallRecord(workspacePkg.pin, { workspaceId: "ws-1" })?.status).toBe(
      "ready",
    );
  });

  it("restart recovery re-checks host compatibility and dependency bytes", () => {
    const depBytes = new TextEncoder().encode("dependency-bytes");
    const depRef = casRefOf(depBytes);

    // 1) A healthy install: dependency bytes are really readable.
    const root = makeTempDir("vm-s3-restart-");
    const healthy = createLocalAssetLibrary(root, {
      hostCompatibility: COMPATIBLE_HOST,
      readCasObject: (ref) => (ref === depRef ? depBytes : null),
    });
    const pkg = makeV1Envelope({
      id: "restart-recipe",
      version: "1.0.0",
      dependencies: [dependency(depRef)],
    });
    healthy.publishPackage(pkg);
    healthy.installPackage(pkg.pin, COMPATIBLE_HOST);
    expect(healthy.getInstallRecord(pkg.pin)?.status).toBe("ready");
    expect(healthy.listInstalled()).toHaveLength(1);

    // 2) Restart with the SAME environment: still ready, package readable.
    const restarted = createLocalAssetLibrary(root, {
      hostCompatibility: COMPATIBLE_HOST,
      readCasObject: (ref) => (ref === depRef ? depBytes : null),
    });
    expect(restarted.getInstallRecord(pkg.pin)?.status).toBe("ready");
    expect(restarted.getPackage(pkg.pin)?.pin.digest).toBe(pkg.pin.digest);

    // 3) Restart where the dependency bytes are gone: a persisted `ready` must
    // NOT survive. The record is durably downgraded to missing-dependency.
    const missing = createLocalAssetLibrary(root, {
      hostCompatibility: COMPATIBLE_HOST,
      readCasObject: () => null,
    });
    const missingRecord = missing.getInstallRecord(pkg.pin);
    expect(missingRecord?.status).toBe("missing-dependency");
    expect(missingRecord?.failureReason).toMatch(/missing|empty/);
    expect(missing.listInstalled()).toHaveLength(0);
    // The downgrade is durable, not just this instance's memory.
    expect(createLocalAssetLibrary(root).getInstallRecord(pkg.pin)?.status).toBe(
      "missing-dependency",
    );

    // 4) Fresh root: restart against an incompatible host downgrades ready.
    const compatRoot = makeTempDir("vm-s3-restart-host-");
    const before = createLocalAssetLibrary(compatRoot, { hostCompatibility: COMPATIBLE_HOST });
    before.publishPackage(pkg);
    before.installPackage(pkg.pin, COMPATIBLE_HOST);
    expect(before.getInstallRecord(pkg.pin)?.status).toBe("ready");
    const incompatible = createLocalAssetLibrary(compatRoot, {
      hostCompatibility: { adapters: ["other-adapter"], rigFamilies: [] },
    });
    expect(incompatible.getInstallRecord(pkg.pin)?.status).toBe("incompatible");
    expect(incompatible.listInstalled()).toHaveLength(0);
  });

  it("is idempotent, rejects same-version/different-digest, and never leaves a ghost ready", async () => {
    const depBytes = new TextEncoder().encode("present-bytes");
    const depRef = casRefOf(depBytes);
    const missingRef = `sha256:${"9".repeat(64)}`;
    const root = makeTempDir("vm-s3-atomic-");

    const library = createLocalAssetLibrary(root, {
      hostCompatibility: COMPATIBLE_HOST,
      readCasObject: (ref) => (ref === depRef ? depBytes : null),
    });
    const stable = makeV1Envelope({ id: "atomic", version: "1.0.0", action: "wave" });
    library.publishPackage(stable);

    // Same pin installed repeatedly (including a concurrent burst): one durable
    // record and the same identity, never a duplicate activation.
    const first = library.installPackage(stable.pin, COMPATIBLE_HOST);
    const burst = await Promise.all(
      Array.from({ length: 6 }, () =>
        Promise.resolve().then(() => library.installPackage(stable.pin, COMPATIBLE_HOST)),
      ),
    );
    for (const installed of burst) expect(installed.pin).toEqual(first.pin);
    expect(
      library.listInstallRecords({ pin: stable.pin }).filter((r) => r.status === "ready"),
    ).toHaveLength(1);

    // Same id@version with a different digest fails closed.
    const conflictingPin: LibraryItemPin = {
      id: stable.pin.id,
      version: stable.pin.version,
      digest: computeLibraryPayloadDigest({
        ...stable.payload,
        defaultParams: { ...stable.payload.defaultParams, action: "point" },
      }),
    };
    let conflict: unknown;
    try {
      library.installPackage(conflictingPin, COMPATIBLE_HOST);
    } catch (error) {
      conflict = error;
    }
    expect(conflict).toBeInstanceOf(LibraryError);
    expect((conflict as LibraryError).code).toBe("LIBRARY_VERSION_CONFLICT");

    // Missing dependency: activation fails atomically, record is honest, and
    // there is NO ghost `ready` entry.
    const depPkg = makeV1Envelope({
      id: "atomic-dependency",
      version: "1.0.0",
      dependencies: [dependency(depRef)],
    });
    library.publishPackage(depPkg);
    expect(() =>
      library.installPackage(
        depPkg.pin,
        COMPATIBLE_HOST,
        {},
        {
          verifyDependencies: true,
          readCasObject: () => null,
        },
      ),
    ).toThrow(LibraryError);
    expect(library.getInstallRecord(depPkg.pin)?.status).toBe("missing-dependency");
    expect(
      library.listInstalled().some((e) => contractKey(e.pin) === contractKey(depPkg.pin)),
    ).toBe(false);
    expect(
      library
        .listInstallRecords({ status: "ready" })
        .some((r) => r.pinKey === contractKey(depPkg.pin)),
    ).toBe(false);

    // A different package with a missing dependency does not block the good one.
    const missingPkg = makeV1Envelope({
      id: "atomic-missing",
      version: "1.0.0",
      dependencies: [dependency(missingRef)],
    });
    library.publishPackage(missingPkg);
    expect(() =>
      library.installPackage(missingPkg.pin, COMPATIBLE_HOST, {}, { verifyDependencies: true }),
    ).toThrow(LibraryError);
    expect(library.getInstallRecord(stable.pin)?.status).toBe("ready");
    expect(library.listInstalled().map((e) => e.pin.id)).toEqual(["atomic"]);
  });

  it("persists install facts in SQLite when a connection is supplied", () => {
    const dir = makeTempDir("vm-s3-sqlite-");
    const connection = openProjectStore(join(dir, "store.sqlite"));
    try {
      runMigrations(connection);
      const root = join(dir, "library");
      const library = createLocalAssetLibrary(root, {
        connection,
        hostCompatibility: COMPATIBLE_HOST,
      });
      const pkg = makeV1Envelope({ id: "sqlite-item", version: "1.0.0" });
      library.publishPackage(pkg);
      library.installPackage(pkg.pin, COMPATIBLE_HOST, { projectId: "proj-sql" });

      const rows = connection.db
        .prepare(
          "SELECT pin_key, scope_key, status, verification_status FROM library_installations",
        )
        .all() as unknown as Array<Record<string, string>>;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.["pin_key"]).toBe(contractKey(pkg.pin));
      expect(rows[0]?.["scope_key"]).toBe("project:proj-sql");
      expect(rows[0]?.["status"]).toBe("ready");

      // A brand-new store instance reads the durable fact back.
      const restarted = createLocalAssetLibrary(root, {
        connection,
        hostCompatibility: COMPATIBLE_HOST,
      });
      expect(restarted.getInstallRecord(pkg.pin, { projectId: "proj-sql" })?.status).toBe("ready");
    } finally {
      connection.close();
    }
  });
});

describe("S3 RA-12 — proof verification uses real evidence bytes", () => {
  it("verifies only when every evidence object is readable and hashes to its ref", () => {
    const evidenceBytes = new TextEncoder().encode("visual-qa-frame");
    const evidenceRef = casRefOf(evidenceBytes);
    const payload = makeV2RecipePayload();
    const digest = computeLibraryPayloadDigest(payload);
    const proof: LibraryVisualQaProofLike = {
      candidateDigest: digest,
      passed: true,
      checks: ["visual-qa:poster", "visual-qa:no-pops"],
      verifiedAt: "2026-11-28T00:00:00.000Z",
      evidenceRefs: [evidenceRef],
    };
    const envelope = makeV2Envelope(payload, proof);

    const verified = verifyLibraryProof(envelope, {
      readObject: (ref) => (ref === evidenceRef ? evidenceBytes : null),
    });
    expect(verified.verified).toBe(true);
    expect(verified.status).toBe("verified");

    // Missing evidence bytes -> invalid, never a pass.
    const missing = verifyLibraryProof(envelope, { readObject: () => null });
    expect(missing.verified).toBe(false);
    expect(missing.status).toBe("invalid");

    // Tampered evidence bytes -> invalid.
    const tampered = verifyLibraryProof(envelope, {
      readObject: () => new TextEncoder().encode("tampered"),
    });
    expect(tampered.verified).toBe(false);
    expect(tampered.status).toBe("invalid");

    // Evidence declared but no reader -> declaration only.
    const declared = verifyLibraryProof(envelope);
    expect(declared.verified).toBe(false);
    expect(declared.status).toBe("declared");

    // Tampered candidate digest -> invalid.
    const wrongDigest = verifyLibraryProof(
      makeV2Envelope(payload, {
        ...proof,
        candidateDigest: `sha256:${"1".repeat(64)}`,
      }),
      { readObject: () => evidenceBytes },
    );
    expect(wrongDigest.verified).toBe(false);
    expect(wrongDigest.status).toBe("invalid");

    // Schema/digest pass alone (no proof) is `unverified`, never `verified`.
    const noProof = verifyLibraryProof(makeV2Envelope(payload));
    expect(noProof.verified).toBe(false);
    expect(noProof.status).toBe("unverified");

    // A legacy V1 boolean stays a declaration.
    const legacy = verifyLibraryProof(makeV1Envelope({ id: "legacy", version: "1.0.0" }), {
      readObject: () => evidenceBytes,
    });
    expect(legacy.verified).toBe(false);
    expect(legacy.status).toBe("legacy-boolean");
  });

  it("activates verified packages as ready and unverified ones as review-pending", () => {
    const evidenceBytes = new TextEncoder().encode("proof-evidence");
    const evidenceRef = casRefOf(evidenceBytes);
    const library = createLocalAssetLibrary(makeTempDir("vm-s3-proof-store-"), {
      hostCompatibility: COMPATIBLE_HOST,
      readCasObject: (ref) => (ref === evidenceRef ? evidenceBytes : null),
    });

    const verifiedPayload = makeV2RecipePayload("Verified");
    const verifiedDigest = computeLibraryPayloadDigest(verifiedPayload);
    const verifiedEnvelope = makeV2Envelope(verifiedPayload, {
      candidateDigest: verifiedDigest,
      passed: true,
      checks: ["visual-qa:real"],
      verifiedAt: "2026-11-28T00:00:00.000Z",
      evidenceRefs: [evidenceRef],
    });
    library.publishPackage(verifiedEnvelope);
    library.installPackage(
      verifiedEnvelope.pin,
      COMPATIBLE_HOST,
      {},
      {
        requireVerifiedProof: true,
      },
    );
    const verifiedRecord = library.getInstallRecord(verifiedEnvelope.pin);
    expect(verifiedRecord?.status).toBe("ready");
    expect(verifiedRecord?.verificationStatus).toBe("verified");

    // No proof at all: never activated as visual-ready.
    const unprovenPayload = makeV2RecipePayload("Unproven");
    const unprovenEnvelope = makeV2Envelope(unprovenPayload, undefined, "s3.unproven");
    library.publishPackage(unprovenEnvelope);
    library.installPackage(
      unprovenEnvelope.pin,
      COMPATIBLE_HOST,
      {},
      {
        requireVerifiedProof: true,
      },
    );
    const unprovenRecord = library.getInstallRecord(unprovenEnvelope.pin);
    expect(unprovenRecord?.status).toBe("review-pending");
    expect(unprovenRecord?.verificationStatus).toBe("unverified");
    expect(() =>
      library.materializeLibraryItem({
        projectId: "proj-A",
        targetShotId: "shot-1",
        itemPin: unprovenEnvelope.pin,
        expectedHeadRevisionId: "rev-1",
      }),
    ).toThrow(LibraryError);

    // The publisher's proof is preserved verbatim, never replaced.
    expect(library.getPackage(verifiedEnvelope.pin)?.proof).toEqual(verifiedEnvelope.proof);
  });
});
