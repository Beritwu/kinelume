// S3 / RA-10 — the remote Asset Library sync must be faithful to the immutable
// index pin and to the publisher's metadata. Replaces the pre-S3 expectations
// (which accepted a self-consistent package whose pin differed from the index,
// rewrote scope to `global`, rewrote requires, and fabricated `passed: true`).
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeLibraryPayloadDigest,
  createLocalAssetLibrary,
  createProjectCommandApi,
  type LibraryDependencyRef,
  type LibraryPackagePayload,
  type LibraryPayloadV2,
  type LibraryProvenance,
  type LibraryPublicationEnvelope,
  type LibraryPublicationEnvelopeV2,
  type LibraryRequires,
  type LibraryRequiresV2,
  type LibraryScope,
  type LibraryVisualQaProof,
  type RecipeContent,
} from "@motion/core";
import { ASSET_LIBRARY_OPERATION_METHODS } from "@motion/mcp-app";
import { openProjectStore, runMigrations } from "@motion/project-store";
import { createWorkbenchDispatcher } from "./operations.js";

const PROVENANCE: LibraryProvenance = {
  sourceUrl: "https://github.com/Beritwu/video-master-assets",
  upstreamRef: "s3remote",
  license: "MIT",
  attribution: "Video Master remote test assets",
};

const HOST_COMPATIBILITY = {
  adapters: ["remotion"],
  rigFamilies: ["vm-humanoid-v1"],
  adapterBuild: "1.4.0",
  componentVersions: { "vcg.vector.scene": "1", "vcg.type.kinetic": "1" },
  features: ["vector-scene-v1"],
};

function casRefOf(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function makeV1Envelope(input: {
  readonly id: string;
  readonly version: string;
  readonly scope: LibraryScope;
  readonly requires: LibraryRequiresV2;
  readonly proof: LibraryVisualQaProof;
  readonly dependencies?: readonly LibraryDependencyRef[];
}): LibraryPublicationEnvelope {
  const payload: LibraryPackagePayload = {
    schemaVersion: 1,
    capabilityId: "vcg.vector.scene",
    defaultParams: {
      width: 1280,
      height: 720,
      opacity: 1,
      scene: {
        viewBoxWidth: 100,
        viewBoxHeight: 100,
        background: "#0b132b",
        nodes: [{ id: "dot", kind: "circle", cx: 50, cy: 50, r: 20, fill: "#D97757" }],
      },
    },
    dependencies: input.dependencies ?? [],
  };
  const digest = computeLibraryPayloadDigest(payload);
  return {
    pin: { id: input.id, version: input.version, digest },
    kind: "recipe",
    title: input.id,
    description: "Remote test asset",
    tags: ["remote"],
    scope: input.scope,
    provenance: PROVENANCE,
    requires: input.requires as LibraryRequires,
    payload,
    proof: { ...input.proof, candidateDigest: digest },
  };
}

function makeV2RecipeEnvelope(input: {
  readonly id: string;
  readonly version: string;
}): LibraryPublicationEnvelopeV2 {
  const content: RecipeContent = {
    kind: "recipe",
    instances: [
      {
        instanceId: "headline",
        capabilityId: "vcg.type.kinetic",
        params: { width: 1280, height: 720, headline: "Remote" },
      },
    ],
  };
  const payload: LibraryPayloadV2 = {
    schemaVersion: 2,
    kind: "recipe",
    requires: { adapterId: "remotion", schemaVersion: 2 },
    dependencies: [],
    parameters: [],
    content,
    provenance: PROVENANCE,
    declaredScope: { kind: "global" },
  };
  return {
    pin: { id: input.id, version: input.version, digest: computeLibraryPayloadDigest(payload) },
    kind: "recipe",
    title: input.id,
    description: "Remote V2 test asset",
    tags: ["remote", "v2"],
    payload,
  };
}

function indexEntry(envelope: LibraryPublicationEnvelope | LibraryPublicationEnvelopeV2) {
  return {
    pin: `${envelope.pin.id}@${envelope.pin.version}@${envelope.pin.digest}`,
    id: envelope.pin.id,
    version: envelope.pin.version,
    digest: envelope.pin.digest,
    category: "s3-remote",
    kind: envelope.kind,
    rawUrl: `https://remote.example/${envelope.pin.id}.json`,
  };
}

describe("ui/sync-remote-library (S3/RA-10 faithful index + metadata sync)", () => {
  it("verifies the index pin, preserves publisher metadata, and reports honest counts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vm-remote-sync-"));
    const conn = openProjectStore(join(dir, "store.sqlite"));
    try {
      runMigrations(conn);
      const commandApi = createProjectCommandApi(conn);
      await commandApi.createProject({
        id: "proj-sync",
        composition: { width: 1280, height: 720, fps: 30, durationInFrames: 300 },
        seed: 1,
      });

      const evidenceBytes = new TextEncoder().encode("remote-visual-qa-evidence");
      const evidenceRef = casRefOf(evidenceBytes);
      const missingDepRef = `sha256:${"9".repeat(64)}`;
      const casObjects = new Map<string, Uint8Array>([[evidenceRef, evidenceBytes]]);
      const readObject = (ref: string): Uint8Array | null => casObjects.get(ref) ?? null;

      // A: fully verified proof + preserved project scope/requires.
      const verified = makeV1Envelope({
        id: "remote.verified",
        version: "1.0.0",
        scope: { kind: "project", projectId: "proj-sync" },
        requires: {
          adapterId: "remotion",
          minAdapterBuild: "1.0.0",
          rigFamily: "vm-humanoid-v1",
          componentVersions: { "vcg.vector.scene": "1" },
          requiredFeatures: ["vector-scene-v1"],
        },
        proof: {
          candidateDigest: "",
          passed: true,
          checks: ["publisher-visual-qa"],
          verifiedAt: "2026-11-27T16:07:59.730Z",
          evidenceRefs: [evidenceRef],
        },
      });
      // B: legacy boolean proof (no evidence) -> review-pending, never ready.
      const legacy = makeV1Envelope({
        id: "remote.legacy",
        version: "1.0.0",
        scope: { kind: "global" },
        requires: { adapterId: "remotion", rigFamily: "vm-humanoid-v1" },
        proof: {
          candidateDigest: "",
          passed: true,
          checks: ["svg-sanitizer", "vcg.vector.scene-schema"],
          verifiedAt: "2026-11-27T16:07:59.730Z",
        },
      });
      // C: self-digest is valid, but the package pin differs from the index pin.
      const mismatch = makeV1Envelope({
        id: "remote.mismatch",
        version: "1.0.0",
        scope: { kind: "global" },
        requires: { adapterId: "remotion" },
        proof: {
          candidateDigest: "",
          passed: true,
          checks: ["publisher-visual-qa"],
          verifiedAt: "2026-11-27T16:07:59.730Z",
        },
      });
      // D: declares a dependency whose bytes are absent -> missing-dependency.
      const missingDependency = makeV1Envelope({
        id: "remote.missing-dependency",
        version: "1.0.0",
        scope: { kind: "global" },
        requires: { adapterId: "remotion" },
        proof: {
          candidateDigest: "",
          passed: true,
          checks: ["svg-sanitizer"],
          verifiedAt: "2026-11-27T16:07:59.730Z",
        },
        dependencies: [
          { ref: missingDepRef, scope: { kind: "global" }, role: "image", license: "CC0-1.0" },
        ],
      });
      // E: V2 package with NO proof -> review-pending; no `passed: true` invented.
      const unproven = makeV2RecipeEnvelope({ id: "remote.unproven", version: "1.0.0" });

      const mismatchIndexEntry = {
        ...indexEntry(mismatch),
        // The index expects a different (valid-looking) digest; the downloaded
        // package is self-consistent but must still be rejected.
        digest: `sha256:${"0".repeat(64)}`,
        pin: `remote.mismatch@1.0.0@sha256:${"0".repeat(64)}`,
      };

      const indexItems = [
        indexEntry(verified),
        indexEntry(legacy),
        mismatchIndexEntry,
        indexEntry(missingDependency),
        indexEntry(unproven),
      ];
      const packagesByUrl = new Map<string, unknown>([
        [`https://remote.example/${verified.pin.id}.json`, verified],
        [`https://remote.example/${legacy.pin.id}.json`, legacy],
        [`https://remote.example/${mismatch.pin.id}.json`, mismatch],
        [`https://remote.example/${missingDependency.pin.id}.json`, missingDependency],
        [`https://remote.example/${unproven.pin.id}.json`, unproven],
      ]);

      const mockFetch = (async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith("/index.json")) {
          return new Response(JSON.stringify({ schemaVersion: 1, items: indexItems }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        const pkg = packagesByUrl.get(url);
        if (pkg === undefined) return new Response("not found", { status: 404 });
        return new Response(JSON.stringify(pkg), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;

      const library = createLocalAssetLibrary(join(dir, "lib"), {
        hostCompatibility: HOST_COMPATIBILITY,
        readCasObject: readObject,
      });
      const installedIds: string[] = [];

      const dispatcher = createWorkbenchDispatcher({
        connection: conn,
        commandApi,
        facade: {} as never,
        source: { read: async () => ({}) as never },
        projectId: "proj-sync",
        assetLibrary: library,
        hostCompatibility: HOST_COMPATIBILITY,
        readCasObject: readObject,
        onLibraryItemInstalled: (env) => installedIds.push(env.pin.id),
        remoteFetch: mockFetch,
      });

      const first = (await dispatcher.handle(ASSET_LIBRARY_OPERATION_METHODS.syncRemoteLibrary, {
        projectId: "proj-sync",
        category: "s3-remote",
      })) as {
        totalRemote: number;
        matchedCount: number;
        downloadedCount: number;
        syncedCount: number;
        readyCount: number;
        reviewPendingCount: number;
        missingDependencyCount: number;
        skippedAlreadyInstalled: number;
        failedCount: number;
        errors: Array<{ id: string; error: string; code?: string }>;
      };

      // Counts are distinct and honest: download != activation != visual pass.
      expect(first.totalRemote).toBe(5);
      expect(first.matchedCount).toBe(5);
      expect(first.downloadedCount).toBe(4);
      expect(first.syncedCount).toBe(3);
      expect(first.readyCount).toBe(1);
      expect(first.reviewPendingCount).toBe(2);
      expect(first.missingDependencyCount).toBe(1);
      expect(first.skippedAlreadyInstalled).toBe(0);
      expect(first.failedCount).toBe(1);
      expect(first.errors.find((e) => e.id === "remote.mismatch")?.error).toMatch(
        /identity mismatch/,
      );
      expect(first.errors.find((e) => e.id === "remote.missing-dependency")?.code).toBe(
        "missing-dependency",
      );

      // A: index identity verified; publisher scope/requires/proof preserved.
      const storedVerified = library.getPackage(verified.pin);
      expect(storedVerified?.scope).toEqual({ kind: "project", projectId: "proj-sync" });
      expect(storedVerified?.requires).toEqual(verified.requires);
      expect(storedVerified?.proof).toEqual(verified.proof);
      const verifiedRecord = library.getInstallRecord(verified.pin, { projectId: "proj-sync" });
      expect(verifiedRecord?.status).toBe("ready");
      expect(verifiedRecord?.verificationStatus).toBe("verified");
      expect(verifiedRecord?.publisherProof).toEqual(verified.proof);

      // B: legacy boolean proof is preserved but NOT promoted to a visual pass.
      const legacyRecord = library.getInstallRecord(legacy.pin);
      expect(legacyRecord?.status).toBe("review-pending");
      expect(legacyRecord?.verificationStatus).toBe("legacy-boolean");
      expect(legacyRecord?.publisherProof).toEqual(legacy.proof);

      // E: no proof was invented for a package that shipped none.
      const storedUnproven = library.getPackage(unproven.pin);
      expect(storedUnproven?.proof).toBeUndefined();
      expect(library.getInstallRecord(unproven.pin)?.status).toBe("review-pending");
      expect(library.getInstallRecord(unproven.pin)?.verificationStatus).toBe("unverified");

      // C never entered the local catalog; D is durably missing-dependency.
      expect(library.getPackage(mismatch.pin)).toBeNull();
      expect(library.getInstallRecord(missingDependency.pin)?.status).toBe("missing-dependency");
      expect(installedIds.sort()).toEqual(["remote.legacy", "remote.unproven", "remote.verified"]);

      // Re-sync: active exact pins are skipped; the missing dependency retries.
      const second = (await dispatcher.handle(ASSET_LIBRARY_OPERATION_METHODS.syncRemoteLibrary, {
        projectId: "proj-sync",
        category: "s3-remote",
      })) as {
        downloadedCount: number;
        syncedCount: number;
        readyCount: number;
        reviewPendingCount: number;
        missingDependencyCount: number;
        skippedAlreadyInstalled: number;
        failedCount: number;
      };
      expect(second.skippedAlreadyInstalled).toBe(3);
      expect(second.downloadedCount).toBe(1);
      expect(second.syncedCount).toBe(0);
      expect(second.readyCount).toBe(0);
      expect(second.reviewPendingCount).toBe(0);
      expect(second.missingDependencyCount).toBe(1);
      expect(second.failedCount).toBe(1);
    } finally {
      conn.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
