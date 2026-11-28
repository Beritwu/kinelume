// S7 (VM-REQ-RUNTIME-ASSET-SEPARATION-001) — the 16 built-in Style Packs adapt
// to one Library V2 protocol, and the whole runtime survives a clean offline
// backup/restore into an empty directory. Covers RA-02, RA-19, RA-23 and RA-25.
//
// Part 1 proves bundled and independently installed sources decode, check
// compatibility and materialize through the SAME V2 code, for starter/intro/
// outro with headline/subhead/accent overrides.
//
// Part 2 writes real production/archive/binding/install/outbox facts, takes a
// consistent SQLite snapshot (`VACUUM INTO`) plus CAS + library bytes, deletes
// the original directory, disables `fetch` (ENOTFOUND) and reopens everything
// from the empty restored directory.
//
// Part 3 checks declared resource ceilings fail closed without truncation.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createCasByteStore,
  createExtractionOutboxStore,
  createProductionStore,
  getProjectHead,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";

import { createProjectCommandApi } from "../src/commands/index.js";
import {
  LIBRARY_RESOURCE_LIMITS,
  applyLibraryPlanIfHead,
  computeLibraryPayloadDigest,
  createLocalAssetLibrary,
  decodeLibraryEnvelope,
  evaluateLibraryCompatibility,
  planLibraryMaterialization,
  validateLibraryEnvelopeV2,
  validateLibraryPayloadV2,
  type LibraryBindingDocument,
  type LibraryHostCompatibility,
  type LibraryPayloadV2,
  type LibraryPublicationEnvelopeV2,
  type LibraryStylePackTemplate,
} from "../src/library/index.js";
import { runManagedProduction } from "../src/production-lifecycle/index.js";
import {
  adaptStylePackToLibraryEnvelopeV2,
  instantiateStylePack,
  listBuiltinStylePackEnvelopesV2,
  listBuiltinStylePacks,
} from "../src/style-pack/index.js";

const COMPOSITION = { width: 1280, height: 720, fps: 30, durationInFrames: 90 };
const DOC_REF = `sha256:${"1".repeat(64)}`;
const TEMPLATES: readonly LibraryStylePackTemplate[] = ["starter", "intro", "outro"];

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

function hostFor(envelope: LibraryPublicationEnvelopeV2): LibraryHostCompatibility {
  return {
    adapters: [envelope.payload.requires.adapterId],
    componentVersions: envelope.payload.requires.componentVersions ?? {},
  };
}

function sha256OfBytes(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function inputFor(
  envelope: LibraryPublicationEnvelopeV2,
  template: LibraryStylePackTemplate,
  parameters?: Readonly<Record<string, unknown>>,
) {
  return {
    projectId: "proj-s7",
    targetShotId: "shot-s7",
    itemPin: envelope.pin,
    expectedHeadRevisionId: "rev-s7",
    template,
    ...(parameters !== undefined ? { parameters } : {}),
  };
}

/** A verified V2 proof bound to real, readable evidence bytes (test fixture). */
function verifiedEnvelope(packId: string, evidenceRef: string): LibraryPublicationEnvelopeV2 {
  const pack = listBuiltinStylePacks().find((candidate) => candidate.id === packId)!;
  const base = adaptStylePackToLibraryEnvelopeV2(pack);
  return adaptStylePackToLibraryEnvelopeV2(pack, {
    proof: {
      candidateDigest: base.pin.digest,
      passed: true,
      checks: ["visual-qa:s7-offline-fixture"],
      verifiedAt: "2026-11-28T00:00:00.000Z",
      evidenceRefs: [evidenceRef],
    },
  });
}

describe("S7 RA-02/RA-23 — all 16 built-in Style Packs share the V2 protocol", () => {
  it("adapts every built-in pack to a valid, deterministic style-pack V2 envelope", () => {
    const packs = listBuiltinStylePacks();
    const envelopes = listBuiltinStylePackEnvelopesV2();
    expect(envelopes).toHaveLength(16);
    expect(envelopes.map((envelope) => envelope.pin.id)).toEqual(packs.map((pack) => pack.id));

    for (const [index, pack] of packs.entries()) {
      const envelope = envelopes[index]!;
      expect(validateLibraryEnvelopeV2(envelope).issues).toEqual([]);
      expect(envelope.payload.kind).toBe("style-pack");
      expect(envelope.payload.content.kind).toBe("style-pack");
      expect(envelope.pin.id).toBe(pack.id);
      expect(envelope.pin.version).toBe(pack.version);
      expect(envelope.payload.content.packId).toBe(pack.id);
      expect(envelope.provenance.sourceUrl).toBe(`bundled://style-pack/${pack.id}`);
      expect(envelope.pin.digest).toBe(computeLibraryPayloadDigest(envelope.payload));

      // Deterministic: adapting the same pack twice never changes identity.
      const again = adaptStylePackToLibraryEnvelopeV2(pack);
      expect(again.pin.digest).toBe(envelope.pin.digest);
      expect(again.payload).toEqual(envelope.payload);

      // The compatibility checker is the real one, not a hard-coded pass.
      expect(evaluateLibraryCompatibility(envelope.payload.requires, hostFor(envelope))).toEqual({
        compatible: true,
        reasons: [],
      });
    }
  });

  it("keeps starter/intro/outro and overrides identical through bundled vs installed materialization", () => {
    for (const envelope of listBuiltinStylePackEnvelopesV2()) {
      const pack = listBuiltinStylePacks().find((candidate) => candidate.id === envelope.pin.id)!;

      // Legacy StylePack API and the V2 content describe the same experience.
      for (const template of TEMPLATES) {
        const legacy =
          template === "starter"
            ? instantiateStylePack(pack)
            : instantiateStylePack(pack, { template });
        const plan = planLibraryMaterialization(envelope, inputFor(envelope, template));
        expect(
          plan.invocations.map((invocation) => ({
            capabilityId: invocation.capabilityId,
            version: invocation.version,
            params: invocation.params,
          })),
        ).toEqual(
          legacy.map((preset) => ({
            capabilityId: preset.capabilityId,
            version: preset.version,
            params: preset.params,
          })),
        );
      }

      // Independently "install" the same immutable bytes and go through the
      // store's decoder + materializer.
      const library = createLocalAssetLibrary(makeTempDir("vm-s7-installed-"), {
        hostCompatibility: hostFor(envelope),
      });
      library.publishPackage(envelope);
      library.installPackage(envelope.pin, hostFor(envelope));
      const decoded = decodeLibraryEnvelope(library.getPackage(envelope.pin));
      expect(decoded.pin).toEqual(envelope.pin);
      // No proof was fabricated: an unverified bundled pack stays review-pending.
      expect(library.getInstallRecord(envelope.pin)?.status).toBe("review-pending");
      expect(library.getInstallRecord(envelope.pin)?.verificationStatus).toBe("unverified");

      for (const template of TEMPLATES) {
        for (const parameters of [
          undefined,
          { headline: "S7 标题", subhead: "S7 副标题", accent: "#1122ff" },
        ]) {
          const bundled = planLibraryMaterialization(
            envelope,
            inputFor(envelope, template, parameters),
          );
          const installed = planLibraryMaterialization(
            decoded,
            inputFor(envelope, template, parameters),
          );
          expect(installed).toEqual(bundled);
        }
      }

      // Overrides reach the real instances without touching the immutable pack.
      const overridden = planLibraryMaterialization(
        decoded,
        inputFor(envelope, "starter", {
          headline: "Override headline",
          subhead: "Override subhead",
          accent: "#1122ff",
        }),
      );
      const kinetic = overridden.invocations.find(
        (invocation) => invocation.capabilityId === "vcg.type.kinetic",
      )!;
      expect(kinetic.params["headline"]).toBe("Override headline");
      expect(kinetic.params["subhead"]).toBe("Override subhead");
      expect(kinetic.params["accentColor"]).toBe("#1122ff");
      expect(
        overridden.invocations.filter(
          (invocation) => invocation.params["accentColor"] === "#1122ff",
        ).length,
      ).toBeGreaterThanOrEqual(1);
    }
  });

  it("materializes an independently installed, really verified pack as ready", () => {
    const evidence = new TextEncoder().encode("s7-style-pack-visual-qa-evidence");
    const evidenceRef = sha256OfBytes(evidence);
    const envelope = verifiedEnvelope("sp-01-tech-glass", evidenceRef);
    const library = createLocalAssetLibrary(makeTempDir("vm-s7-ready-"), {
      hostCompatibility: hostFor(envelope),
      readCasObject: (ref) => (ref === evidenceRef ? evidence : null),
    });
    library.publishPackage(envelope);
    library.installPackage(envelope.pin, hostFor(envelope), {}, { requireVerifiedProof: true });
    const record = library.getInstallRecord(envelope.pin);
    expect(record?.status).toBe("ready");
    expect(record?.verificationStatus).toBe("verified");

    const installed = library.materializeLibraryItem(
      inputFor(envelope, "starter", { headline: "Installed ready" }),
    );
    const bundled = planLibraryMaterialization(
      envelope,
      inputFor(envelope, "starter", { headline: "Installed ready" }),
    );
    expect(installed).toEqual(bundled);
  });

  it("external source labels change package identity but never execution inputs", () => {
    const pack = listBuiltinStylePacks()[1]!;
    const bundled = adaptStylePackToLibraryEnvelopeV2(pack);
    const external = adaptStylePackToLibraryEnvelopeV2(pack, {
      sourceUrl: `https://assets.example.com/style-packs/${pack.id}.json`,
      upstreamRef: "external-mirror-commit",
      license: "CC-BY-4.0",
      attribution: "External mirror",
    });
    expect(validateLibraryEnvelopeV2(external).issues).toEqual([]);
    expect(external.pin.digest).not.toBe(bundled.pin.digest);

    const library = createLocalAssetLibrary(makeTempDir("vm-s7-external-"), {
      hostCompatibility: hostFor(external),
    });
    library.publishPackage(external);
    library.installPackage(external.pin, hostFor(external));
    const installedExternal = decodeLibraryEnvelope(library.getPackage(external.pin));

    for (const template of TEMPLATES) {
      const parameters = { headline: "External headline", accent: "#010203" };
      const bundledPlan = planLibraryMaterialization(
        bundled,
        inputFor(bundled, template, parameters),
      );
      const externalPlan = planLibraryMaterialization(
        installedExternal,
        inputFor(external, template, parameters),
      );
      const executionInputs = (plan: typeof bundledPlan) =>
        plan.invocations.map((invocation) => ({
          capabilityId: invocation.capabilityId,
          version: invocation.version,
          params: invocation.params,
        }));
      expect(executionInputs(externalPlan)).toEqual(executionInputs(bundledPlan));
      expect(externalPlan.dependencyLock.dependencies).toEqual(
        bundledPlan.dependencyLock.dependencies,
      );
      expect(externalPlan.dependencyLock.componentVersions).toEqual(
        bundledPlan.dependencyLock.componentVersions,
      );
      expect(externalPlan.dependencyLock.adapterId).toBe(bundledPlan.dependencyLock.adapterId);
      expect(externalPlan.dependencyLock.runtimeBuild).toBe(
        bundledPlan.dependencyLock.runtimeBuild,
      );
      expect(externalPlan.sourceBinding.provenance.sourceUrl).toBe(
        external.payload.provenance.sourceUrl,
      );
      expect(externalPlan.sourceBinding.parameterOverrides).toEqual(
        bundledPlan.sourceBinding.parameterOverrides,
      );
    }
  });
});

/* ------------------------------------------------- offline backup and restore */

interface OfflineHarness {
  readonly dir: string;
  readonly dbPath: string;
  readonly casRoot: string;
  readonly libraryRoot: string;
  readonly connection: ProjectStoreConnection;
  readonly cas: ReturnType<typeof createCasByteStore>;
}

async function bootOfflineHarness(): Promise<{
  readonly harness: OfflineHarness;
  readonly envelope: LibraryPublicationEnvelopeV2;
  readonly evidenceRef: string;
}> {
  const dir = makeTempDir("vm-s7-offline-");
  const dbPath = join(dir, "store.sqlite");
  const casRoot = join(dir, "cas");
  const libraryRoot = join(dir, "library");
  const connection = openProjectStore(dbPath);
  runMigrations(connection);
  const cas = createCasByteStore(connection, casRoot);
  const evidenceRef = cas.putObject(
    new TextEncoder().encode("s7-offline-visual-qa-evidence"),
  ).contentHash;
  const envelope = verifiedEnvelope("sp-02-data-explainer", evidenceRef);
  return {
    harness: { dir, dbPath, casRoot, libraryRoot, connection, cas },
    envelope,
    evidenceRef,
  };
}

describe("S7 RA-19/RA-23 — consistent backup and offline restore from an empty directory", () => {
  it("reads old runs, attempts, receipts, installations, bindings and pins with no network", async () => {
    const { harness, envelope, evidenceRef } = await bootOfflineHarness();
    const { dir, dbPath, casRoot, libraryRoot, connection, cas } = harness;
    const projectId = "proj-s7-offline";
    const shotId = "shot-s7-offline";

    let runId = "";
    let attemptId = "";
    let bindingRef = "";
    let bindingDocument: LibraryBindingDocument | null = null;
    let planBefore: ReturnType<typeof planLibraryMaterialization> | null = null;

    try {
      const api = createProjectCommandApi(connection);
      await api.createProject({ id: projectId, composition: COMPOSITION, seed: 7 });
      await api.createShot({
        projectId,
        id: shotId,
        order: 0,
        time: { startFrame: 0, durationInFrames: 90 },
        renderer: {
          rendererId: "remotion",
          document: { kind: "remotion-composition", ref: DOC_REF },
        },
        acceptance: [],
      });

      const library = createLocalAssetLibrary(libraryRoot, {
        connection,
        hostCompatibility: hostFor(envelope),
        readCasObject: (ref) => {
          if (ref === evidenceRef) {
            return new TextEncoder().encode("s7-offline-visual-qa-evidence");
          }
          return cas.readObject(ref);
        },
      });
      library.publishPackage(envelope);
      library.installPackage(envelope.pin, hostFor(envelope), {}, { requireVerifiedProof: true });
      expect(library.getInstallRecord(envelope.pin)?.status).toBe("ready");

      const beforeApply = getProjectHead(connection, projectId)!.revisionId;
      const applied = await applyLibraryPlanIfHead(
        { connection, assetLibrary: library, casRoot },
        {
          projectId,
          targetShotId: shotId,
          itemPin: envelope.pin,
          expectedHeadRevisionId: beforeApply,
          template: "starter",
          parameters: { headline: "Offline restore headline", accent: "#0055ff" },
          applicationToken: "s7-offline-apply",
        },
      );
      bindingRef = applied.libraryBindingRef;
      planBefore = library.materializeLibraryItem({
        projectId,
        targetShotId: shotId,
        itemPin: envelope.pin,
        expectedHeadRevisionId: applied.headRevisionId,
        template: "starter",
        parameters: { headline: "Offline restore headline", accent: "#0055ff" },
      });

      const shot = (await api.listShots({ projectId })).find(
        (candidate) => candidate.id === shotId,
      )!;
      expect(shot.libraryBindingRef).toBe(bindingRef);
      bindingDocument = JSON.parse(
        new TextDecoder().decode(cas.readObject(bindingRef)),
      ) as LibraryBindingDocument;
      expect(bindingDocument.groups).toHaveLength(1);
      expect(bindingDocument.groups[0]!.pin).toEqual(envelope.pin);

      const deliverableRef = cas.putObject(
        new TextEncoder().encode("S7-RESTORED-MP4-BYTES"),
      ).contentHash;
      const head = getProjectHead(connection, projectId)!.revisionId;
      const outcome = await runManagedProduction(
        { connection, casRoot },
        {
          projectId,
          operation: "shot_export",
          context: { callerScope: "s7-offline-test", requestToken: "s7-offline-run" },
          requestPayload: { shotId, revisionId: head },
          baseRevisionId: head,
        },
        {
          prepare: async () => ({
            resolvedSnapshot: {
              schemaVersion: 1,
              planKind: "shot_export",
              projectId,
              shotId,
              revisionId: head,
              capability: shot.capability ?? [],
              libraryBindingRef: bindingRef,
              hostBuild: "host-build-s7",
            },
            requiredDependencies: [
              {
                objectRef: bindingRef,
                role: "dependency",
                retentionClass: "required_original",
              },
            ],
          }),
          execute: async () => ({
            value: { restored: false },
            executedIdentity: {
              renderer: "remotion@4.0.533",
              hostBuild: "host-build-s7",
              revisionId: head,
            },
            resultManifest: { deliverableRef },
            receipt: { shotId, deliverableRef, libraryBindingRef: bindingRef },
            retentionEntries: [
              {
                objectRef: deliverableRef,
                role: "deliverable",
                retentionClass: "required_original",
              },
              {
                objectRef: bindingRef,
                role: "dependency",
                retentionClass: "required_original",
              },
            ],
          }),
        },
      );
      expect(outcome.error).toBeUndefined();
      expect(outcome.archiveError).toBeUndefined();
      expect(outcome.run.archiveStatus).toBe("durable");
      runId = outcome.run.runId;
      attemptId = outcome.attempt.attemptId;
    } finally {
      connection.close();
    }

    // Consistent snapshot: VACUUM INTO reads a transactionally consistent DB,
    // then the immutable CAS/library bytes are copied beside it.
    const backupDir = makeTempDir("vm-s7-restored-");
    const restoredDbPath = join(backupDir, "store.sqlite");
    const restoredCasRoot = join(backupDir, "cas");
    const restoredLibraryRoot = join(backupDir, "library");
    {
      const source = openProjectStore(dbPath);
      try {
        const escaped = restoredDbPath.replace(/'/g, "''");
        source.db.exec(`VACUUM INTO '${escaped}'`);
      } finally {
        source.close();
      }
    }
    cpSync(casRoot, restoredCasRoot, { recursive: true });
    cpSync(libraryRoot, restoredLibraryRoot, { recursive: true });

    // The original working directory is gone and no remote source is reachable.
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dbPath)).toBe(false);

    const originalFetch = globalThis.fetch;
    let networkCalls = 0;
    globalThis.fetch = (async () => {
      networkCalls += 1;
      throw new Error("ENOTFOUND: network disabled for offline restore");
    }) as typeof fetch;

    try {
      const restoredConn = openProjectStore(restoredDbPath);
      try {
        runMigrations(restoredConn);
        const restoredCas = createCasByteStore(restoredConn, restoredCasRoot);
        const restoredStore = createProductionStore(restoredConn, restoredCasRoot);
        const restoredOutbox = createExtractionOutboxStore(restoredConn);

        const run = restoredStore.getRunById(runId);
        expect(run?.executionStatus).toBe("succeeded");
        expect(run?.archiveStatus).toBe("durable");
        expect(restoredStore.getAttemptById(attemptId)?.runId).toBe(runId);
        expect(restoredStore.listRunAttempts(runId).length).toBeGreaterThan(0);
        const receipt = restoredStore.getRunReceipt(runId) as {
          receipt?: { shotId?: string; libraryBindingRef?: string };
        };
        expect(receipt.receipt?.shotId).toBe(shotId);
        expect(receipt.receipt?.libraryBindingRef).toBe(bindingRef);
        expect(restoredCas.readObject(bindingRef).byteLength).toBeGreaterThan(0);

        // The S6 outbox task written in the archive transaction is still there.
        const tasks = restoredOutbox.listTasks({ runId });
        expect(tasks).toHaveLength(1);
        expect(tasks[0]?.status).toBe("pending");

        // The persisted installation and the old pin materialize offline.
        const restoredLibrary = createLocalAssetLibrary(restoredLibraryRoot, {
          connection: restoredConn,
          hostCompatibility: hostFor(envelope),
          readCasObject: (ref) => restoredCas.readObject(ref),
        });
        const record = restoredLibrary.getInstallRecord(envelope.pin);
        expect(record?.status).toBe("ready");
        expect(record?.verificationStatus).toBe("verified");
        expect(restoredLibrary.getPackage(envelope.pin)?.pin).toEqual(envelope.pin);
        expect(decodeLibraryEnvelope(restoredLibrary.getPackage(envelope.pin))).toEqual(envelope);

        const restoredPlan = restoredLibrary.materializeLibraryItem({
          projectId,
          targetShotId: shotId,
          itemPin: envelope.pin,
          expectedHeadRevisionId: run?.baseRevisionId ?? planBefore!.expectedHeadRevisionId,
          template: "starter",
          parameters: { headline: "Offline restore headline", accent: "#0055ff" },
        });
        expect(restoredPlan.invocations).toEqual(planBefore!.invocations);
        expect(restoredPlan.dependencyLock).toEqual(planBefore!.dependencyLock);
        expect(restoredPlan.sourceBinding).toEqual(planBefore!.sourceBinding);

        // The shot's binding document and revision identity survived.
        const restoredShot = (
          await createProjectCommandApi(restoredConn).listShots({ projectId })
        ).find((candidate) => candidate.id === shotId)!;
        expect(restoredShot.libraryBindingRef).toBe(bindingRef);
        const restoredBinding = JSON.parse(
          new TextDecoder().decode(restoredCas.readObject(bindingRef)),
        ) as LibraryBindingDocument;
        expect(restoredBinding).toEqual(bindingDocument);

        // The deliverable bytes are readable and hash to the receipt ref.
        const deliverableRef = (
          restoredStore.getRunReceipt(runId) as {
            receipt?: { deliverableRef?: string };
          }
        ).receipt?.deliverableRef;
        expect(deliverableRef).toBeTruthy();
        expect(sha256OfBytes(restoredCas.readObject(deliverableRef!))).toBe(deliverableRef);

        expect(networkCalls).toBe(0);
      } finally {
        restoredConn.close();
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("S7 RA-25 — declared resource ceilings fail closed without truncation", () => {
  function mediaPayload(overrides: Partial<LibraryPayloadV2> = {}): LibraryPayloadV2 {
    return {
      schemaVersion: 2,
      kind: "media",
      requires: { adapterId: "remotion", schemaVersion: 2 },
      dependencies: [],
      parameters: [],
      content: {
        kind: "media",
        mediaKind: "image",
        assetRef: `sha256:${"a".repeat(64)}`,
        mediaType: "image/png",
        width: 1280,
        height: 720,
      },
      provenance: {
        sourceUrl: "https://example.com/s7-limits",
        upstreamRef: "s7-limits",
        license: "MIT",
        attribution: "S7 limits fixture",
      },
      declaredScope: { kind: "global" },
      ...overrides,
    };
  }

  it("refuses oversized payloads, deep nesting, too many dependencies and oversized media", () => {
    const oversized = mediaPayload({
      metadata: { blob: "x".repeat(LIBRARY_RESOURCE_LIMITS.maxPayloadBytes + 1) },
    });
    const oversizedResult = validateLibraryPayloadV2(oversized);
    expect(oversizedResult.valid).toBe(false);
    expect(oversizedResult.issues.map((issue) => issue.code)).toContain("LIBRARY_RESOURCE_LIMIT");

    let deep: Record<string, unknown> = { leaf: true };
    for (let depth = 0; depth < LIBRARY_RESOURCE_LIMITS.maxDepth + 4; depth += 1) {
      deep = { nested: deep };
    }
    const deepResult = validateLibraryPayloadV2(mediaPayload({ metadata: deep }));
    expect(deepResult.valid).toBe(false);
    expect(deepResult.issues.map((issue) => issue.code)).toContain("LIBRARY_RESOURCE_LIMIT");

    const tooManyDependencies = mediaPayload({
      dependencies: Array.from({ length: LIBRARY_RESOURCE_LIMITS.maxDependencies + 1 }, () => ({
        ref: `sha256:${"b".repeat(64)}`,
        scope: { kind: "global" },
        role: "image",
        license: "MIT",
      })),
    });
    const dependencyResult = validateLibraryPayloadV2(tooManyDependencies);
    expect(dependencyResult.valid).toBe(false);
    expect(dependencyResult.issues.map((issue) => issue.code)).toContain("LIBRARY_RESOURCE_LIMIT");

    const hugeMedia = mediaPayload({
      content: {
        kind: "media",
        mediaKind: "image",
        assetRef: `sha256:${"a".repeat(64)}`,
        mediaType: "image/png",
        width: LIBRARY_RESOURCE_LIMITS.maxMediaDimension + 1,
        height: 720,
      },
    });
    const hugeMediaResult = validateLibraryPayloadV2(hugeMedia);
    expect(hugeMediaResult.valid).toBe(false);
    expect(
      hugeMediaResult.issues.some(
        (issue) => issue.code === "LIBRARY_RESOURCE_LIMIT" && issue.path === "content.width",
      ),
    ).toBe(true);

    // No silent truncation: the original oversized string is still intact, and
    // every built-in Style Pack stays comfortably inside the declared ceilings.
    expect((oversized.metadata as { blob: string }).blob).toHaveLength(
      LIBRARY_RESOURCE_LIMITS.maxPayloadBytes + 1,
    );
    for (const envelope of listBuiltinStylePackEnvelopesV2()) {
      expect(validateLibraryPayloadV2(envelope.payload).valid).toBe(true);
    }
  });
});
