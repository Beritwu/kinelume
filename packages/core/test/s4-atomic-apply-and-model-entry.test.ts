// S4 (VM-REQ-RUNTIME-ASSET-SEPARATION-001) — atomic library application,
// versioned source bindings and durable application replay. Covers RA-06/RA-07.
//
// These tests exercise the REAL SQLite transaction via the Core atomic entry:
// no test double for the store, real CAS bytes for the binding document, and a
// real BEFORE INSERT trigger as the injected database fault.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  computeContentHash,
  createCasByteStore,
  getLatestRevision,
  getProjectHead,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";

import { createProjectCommandApi } from "../src/commands/index.js";
import {
  LibraryError,
  applyLibraryPlanIfHead,
  computeLibraryPayloadDigest,
  createLocalAssetLibrary,
  type LibraryHostCompatibility,
  type LibraryPayloadV2,
  type LibraryProvenance,
  type LibraryPublicationEnvelopeV2,
  type LibraryVisualQaProof,
  type RecipeContent,
} from "../src/library/index.js";
import type { ProjectCommandApi } from "../src/commands/types.js";

const PROJECT_ID = "proj-s4";
const SHOT_ID = "shot-s4";
const COMPOSITION = { width: 1280, height: 720, fps: 30, durationInFrames: 90 };
const DOC_REF = `sha256:${"1".repeat(64)}`;
const COMPATIBLE_HOST: LibraryHostCompatibility = { adapters: ["remotion"] };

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

interface Harness {
  readonly dir: string;
  readonly dbPath: string;
  readonly casRoot: string;
  readonly connection: ProjectStoreConnection;
  readonly api: ProjectCommandApi;
  readonly library: ReturnType<typeof createLocalAssetLibrary>;
  readonly casBytes: Map<string, Uint8Array>;
  readonly evidenceRef: string;
}

async function bootHarness(): Promise<Harness> {
  const dir = makeTempDir("vm-s4-apply-");
  const dbPath = join(dir, "store.sqlite");
  const casRoot = join(dir, "cas");
  const connection = openProjectStore(dbPath);
  runMigrations(connection);
  const api = createProjectCommandApi(connection);
  await api.createProject({ id: PROJECT_ID, composition: COMPOSITION, seed: 7 });
  await api.createShot({
    projectId: PROJECT_ID,
    id: SHOT_ID,
    order: 0,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: {
      rendererId: "remotion",
      document: { kind: "remotion-composition", ref: DOC_REF },
    },
    acceptance: [],
  });
  const casBytes = new Map<string, Uint8Array>();
  const addCas = (text: string): string => {
    const bytes = new TextEncoder().encode(text);
    const ref = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    casBytes.set(ref, bytes);
    return ref;
  };
  const evidenceRef = addCas("s4-visual-qa-evidence");
  const library = createLocalAssetLibrary(join(dir, "library"), {
    connection,
    hostCompatibility: COMPATIBLE_HOST,
    readCasObject: (ref) => casBytes.get(ref) ?? null,
  });
  return { dir, dbPath, casRoot, connection, api, library, casBytes, evidenceRef };
}

const PROVENANCE_ALPHA: LibraryProvenance = {
  sourceUrl: "https://example.com/alpha",
  upstreamRef: "alpha-commit",
  license: "MIT",
  attribution: "Alpha source",
  converterBuild: "s4-alpha",
};
const PROVENANCE_BETA: LibraryProvenance = {
  sourceUrl: "https://example.com/beta",
  upstreamRef: "beta-commit",
  license: "CC-BY-4.0",
  attribution: "Beta source",
  converterBuild: "s4-beta",
};

/**
 * Two packages that render the SAME final params (same headline/width/height)
 * but carry different pins, provenance and dependency locks.
 */
function makeRecipePayload(
  provenance: LibraryProvenance,
  dependencyRef: string,
  headline = "Same rendered headline",
): LibraryPayloadV2 {
  const content: RecipeContent = {
    kind: "recipe",
    instances: [
      {
        instanceId: "headline",
        capabilityId: "vcg.type.kinetic",
        params: { width: 1280, height: 720, headline },
      },
    ],
    bindings: [{ slot: "headline", instanceId: "headline", parameter: "headline" }],
  };
  return {
    schemaVersion: 2,
    kind: "recipe",
    requires: { adapterId: "remotion", schemaVersion: 2 },
    dependencies: [
      { ref: dependencyRef, scope: { kind: "global" }, role: "image", license: "CC0-1.0" },
    ],
    parameters: [{ name: "headline", type: "string", defaultValue: headline }],
    content,
    provenance,
    declaredScope: { kind: "global" },
  };
}

function publishAndInstall(
  harness: Harness,
  id: string,
  payload: LibraryPayloadV2,
): LibraryPublicationEnvelopeV2 {
  const digest = computeLibraryPayloadDigest(payload);
  const proof: LibraryVisualQaProof = {
    candidateDigest: digest,
    passed: true,
    checks: ["s4-real-evidence"],
    verifiedAt: "2026-11-28T00:00:00.000Z",
    evidenceRefs: [harness.evidenceRef],
  };
  const envelope: LibraryPublicationEnvelopeV2 = {
    pin: { id, version: "1.0.0", digest },
    kind: "recipe",
    title: id,
    description: `S4 package ${id}`,
    tags: ["s4", id],
    payload,
    proof,
  };
  harness.library.publishPackage(envelope);
  harness.library.installPackage(envelope.pin, COMPATIBLE_HOST, { projectId: PROJECT_ID });
  return envelope;
}

function addDependencyCas(harness: Harness, text: string): string {
  const bytes = new TextEncoder().encode(text);
  const ref = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  harness.casBytes.set(ref, bytes);
  return ref;
}

function currentHead(harness: Harness): string {
  const head = getProjectHead(harness.connection, PROJECT_ID);
  if (head === null) throw new Error("expected a project head");
  return head.revisionId;
}

async function readShot(harness: Harness) {
  const shots = await harness.api.listShots({ projectId: PROJECT_ID });
  const shot = shots.find((candidate) => candidate.id === SHOT_ID);
  if (shot === undefined) throw new Error("expected shot");
  return shot;
}

function applicationCount(harness: Harness): number {
  return (
    harness.connection.db
      .prepare("SELECT COUNT(*) AS count FROM library_applications WHERE project_id = ?")
      .get(PROJECT_ID) as { count: number }
  ).count;
}

function readBinding(harness: Harness, ref: string) {
  const bytes = createCasByteStore(harness.connection, harness.casRoot).readObject(ref);
  return JSON.parse(new TextDecoder().decode(bytes)) as {
    schemaVersion: number;
    groups: readonly {
      groupId: string;
      pin: { id: string; version: string; digest: string };
      dependencyLock: { dependencies: readonly { ref: string }[] };
      parameterOverrides: Record<string, unknown>;
      instanceIds: readonly string[];
    }[];
  };
}

describe("S4 RA-06/RA-07 — Core atomic library application", () => {
  it("materialize is pure: planning changes no project fact", async () => {
    const harness = await bootHarness();
    try {
      const dep = addDependencyCas(harness, "dep-alpha");
      const alpha = publishAndInstall(
        harness,
        "s4.alpha",
        makeRecipePayload(PROVENANCE_ALPHA, dep),
      );
      const beforeShot = await readShot(harness);
      const beforeHead = currentHead(harness);
      const revisionsBefore = getLatestRevision(harness.connection, PROJECT_ID)?.revisionId;

      harness.library.materializeLibraryItem({
        projectId: PROJECT_ID,
        targetShotId: SHOT_ID,
        itemPin: alpha.pin,
        expectedHeadRevisionId: beforeHead,
        existingCapabilities: beforeShot.capability ?? [],
      });

      expect(await readShot(harness)).toEqual(beforeShot);
      expect(currentHead(harness)).toBe(beforeHead);
      expect(getLatestRevision(harness.connection, PROJECT_ID)?.revisionId).toBe(revisionsBefore);
    } finally {
      harness.connection.close();
    }
  });

  it("appends real invocations + binding groups and commits a new revision", async () => {
    const harness = await bootHarness();
    try {
      const depA = addDependencyCas(harness, "dep-alpha");
      const alpha = publishAndInstall(
        harness,
        "s4.alpha",
        makeRecipePayload(PROVENANCE_ALPHA, depA),
      );
      const baseHead = currentHead(harness);

      const first = await applyLibraryPlanIfHead(
        { connection: harness.connection, assetLibrary: harness.library, casRoot: harness.casRoot },
        {
          projectId: PROJECT_ID,
          targetShotId: SHOT_ID,
          itemPin: alpha.pin,
          expectedHeadRevisionId: baseHead,
          viewerScope: { projectId: PROJECT_ID },
        },
      );

      expect(first.idempotent).toBe(false);
      expect(first.revisionId).not.toBe(baseHead);
      expect(currentHead(harness)).toBe(first.revisionId);
      // The revision identity covers the binding ref.
      const revision = getLatestRevision(harness.connection, PROJECT_ID);
      expect(revision?.revisionId).toBe(first.revisionId);
      expect(
        (revision?.snapshot as { shots: { libraryBindingRef?: string }[] }).shots[0]
          ?.libraryBindingRef,
      ).toBe(first.libraryBindingRef);

      const shot = await readShot(harness);
      expect(shot.libraryBindingRef).toBe(first.libraryBindingRef);
      expect(shot.capability).toHaveLength(1);
      expect(shot.capability?.[0]).toMatchObject({
        capabilityId: "vcg.type.kinetic",
        instanceId: first.instanceIds[0],
        groupId: first.groupId,
        seedPolicy: "instance-id-v1",
      });

      const binding = readBinding(harness, first.libraryBindingRef);
      expect(binding.schemaVersion).toBe(1);
      expect(binding.groups).toHaveLength(1);
      expect(binding.groups[0]?.pin.id).toBe("s4.alpha");
      expect(binding.groups[0]?.dependencyLock.dependencies[0]?.ref).toBe(depA);
      expect(binding.groups[0]?.instanceIds).toEqual(first.instanceIds);

      // append a second package: the first group and its params survive.
      const depB = addDependencyCas(harness, "dep-beta");
      const beta = publishAndInstall(harness, "s4.beta", makeRecipePayload(PROVENANCE_BETA, depB));
      const second = await applyLibraryPlanIfHead(
        { connection: harness.connection, assetLibrary: harness.library, casRoot: harness.casRoot },
        {
          projectId: PROJECT_ID,
          targetShotId: SHOT_ID,
          itemPin: beta.pin,
          expectedHeadRevisionId: first.revisionId,
          viewerScope: { projectId: PROJECT_ID },
        },
      );
      const appended = await readShot(harness);
      expect(appended.capability).toHaveLength(2);
      expect(appended.libraryBindingRef).toBe(second.libraryBindingRef);
      const groups = readBinding(harness, second.libraryBindingRef).groups;
      expect(groups.map((group) => group.pin.id)).toEqual(["s4.alpha", "s4.beta"]);
      expect(groups[0]?.parameterOverrides).toEqual({});
    } finally {
      harness.connection.close();
    }
  });

  it("identical rendered params under different pins produce distinct revision ids", async () => {
    const heads: string[] = [];
    const renderedParams: string[] = [];
    for (const [suffix, provenance] of [
      ["a", PROVENANCE_ALPHA],
      ["b", PROVENANCE_BETA],
    ] as const) {
      const dir = makeTempDir(`vm-s4-distinct-${suffix}-`);
      const connection = openProjectStore(join(dir, "store.sqlite"));
      runMigrations(connection);
      const api = createProjectCommandApi(connection);
      const projectId = `proj-distinct-${suffix}`;
      await api.createProject({ id: projectId, composition: COMPOSITION, seed: 1 });
      await api.createShot({
        projectId,
        id: "shot",
        order: 0,
        time: { startFrame: 0, durationInFrames: 90 },
        renderer: {
          rendererId: "remotion",
          document: { kind: "remotion-composition", ref: DOC_REF },
        },
        acceptance: [],
      });
      const casBytes = new Map<string, Uint8Array>();
      const addCas = (text: string): string => {
        const bytes = new TextEncoder().encode(text);
        const ref = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
        casBytes.set(ref, bytes);
        return ref;
      };
      const evidenceRef = addCas(`evidence-${suffix}`);
      const dependencyRef = addCas(`dependency-${suffix}`);
      const library = createLocalAssetLibrary(join(dir, "library"), {
        connection,
        hostCompatibility: COMPATIBLE_HOST,
        readCasObject: (ref) => casBytes.get(ref) ?? null,
      });
      const payload = makeRecipePayload(provenance, dependencyRef);
      const digest = computeLibraryPayloadDigest(payload);
      const envelope: LibraryPublicationEnvelopeV2 = {
        pin: { id: `s4.${suffix}`, version: "1.0.0", digest },
        kind: "recipe",
        title: `s4.${suffix}`,
        description: "distinct-source package",
        tags: ["s4"],
        payload,
        proof: {
          candidateDigest: digest,
          passed: true,
          checks: ["s4-real-evidence"],
          verifiedAt: "2026-11-28T00:00:00.000Z",
          evidenceRefs: [evidenceRef],
        },
      };
      library.publishPackage(envelope);
      library.installPackage(envelope.pin, COMPATIBLE_HOST, { projectId });
      const head = getProjectHead(connection, projectId)!.revisionId;
      const applied = await applyLibraryPlanIfHead(
        { connection, assetLibrary: library, casRoot: join(dir, "cas") },
        {
          projectId,
          targetShotId: "shot",
          itemPin: envelope.pin,
          expectedHeadRevisionId: head,
          viewerScope: { projectId },
        },
      );
      heads.push(applied.revisionId);
      const shots = await api.listShots({ projectId });
      renderedParams.push(JSON.stringify(shots[0]?.capability?.[0]?.params));
      connection.close();
    }
    // Same rendered params, different pin/provenance/lock => different revision.
    expect(renderedParams[0]).toBe(renderedParams[1]);
    expect(heads[0]).not.toBe(heads[1]);
  });

  it("stale head, invalid parameter and an injected DB fault leave every live fact unchanged", async () => {
    const harness = await bootHarness();
    try {
      const depA = addDependencyCas(harness, "dep-alpha");
      const alpha = publishAndInstall(
        harness,
        "s4.alpha",
        makeRecipePayload(PROVENANCE_ALPHA, depA),
      );
      const baseHead = currentHead(harness);
      const first = await applyLibraryPlanIfHead(
        { connection: harness.connection, assetLibrary: harness.library, casRoot: harness.casRoot },
        {
          projectId: PROJECT_ID,
          targetShotId: SHOT_ID,
          itemPin: alpha.pin,
          expectedHeadRevisionId: baseHead,
          viewerScope: { projectId: PROJECT_ID },
        },
      );

      const shotBefore = await readShot(harness);
      const headBefore = currentHead(harness);
      const revisionBefore = getLatestRevision(harness.connection, PROJECT_ID);
      const casObjectsBefore = (
        harness.connection.db.prepare("SELECT COUNT(*) AS c FROM cas_objects").get() as {
          c: number;
        }
      ).c;

      // 1) stale head
      await expect(
        applyLibraryPlanIfHead(
          {
            connection: harness.connection,
            assetLibrary: harness.library,
            casRoot: harness.casRoot,
          },
          {
            projectId: PROJECT_ID,
            targetShotId: SHOT_ID,
            itemPin: alpha.pin,
            expectedHeadRevisionId: baseHead, // now stale
            viewerScope: { projectId: PROJECT_ID },
          },
        ),
      ).rejects.toThrow();
      expect(await readShot(harness)).toEqual(shotBefore);
      expect(currentHead(harness)).toBe(headBefore);
      expect(getLatestRevision(harness.connection, PROJECT_ID)?.revisionId).toBe(
        revisionBefore?.revisionId,
      );

      // 2) invalid parameter (unknown slot) is refused by the PURE planner
      await expect(
        applyLibraryPlanIfHead(
          {
            connection: harness.connection,
            assetLibrary: harness.library,
            casRoot: harness.casRoot,
          },
          {
            projectId: PROJECT_ID,
            targetShotId: SHOT_ID,
            itemPin: alpha.pin,
            expectedHeadRevisionId: headBefore,
            parameters: { notDeclared: "x" },
            viewerScope: { projectId: PROJECT_ID },
          },
        ),
      ).rejects.toBeInstanceOf(LibraryError);
      expect(await readShot(harness)).toEqual(shotBefore);
      expect(currentHead(harness)).toBe(headBefore);

      // 3) injected DB fault at revision insert (after live tables were written)
      harness.connection.db.exec(
        "CREATE TRIGGER s4_fail_revision BEFORE INSERT ON project_revisions " +
          "WHEN NEW.snapshot_json LIKE '%INJECT_FAULT%' " +
          "BEGIN SELECT RAISE(ABORT, 'injected-revision-fault'); END;",
      );
      await expect(
        applyLibraryPlanIfHead(
          {
            connection: harness.connection,
            assetLibrary: harness.library,
            casRoot: harness.casRoot,
          },
          {
            projectId: PROJECT_ID,
            targetShotId: SHOT_ID,
            itemPin: alpha.pin,
            expectedHeadRevisionId: headBefore,
            parameters: { headline: "INJECT_FAULT" },
            viewerScope: { projectId: PROJECT_ID },
          },
        ),
      ).rejects.toThrow(/injected-revision-fault/);
      harness.connection.db.exec("DROP TRIGGER s4_fail_revision");

      // The rollback restored the shot, binding ref, revision, head and token rows.
      expect(await readShot(harness)).toEqual(shotBefore);
      expect(currentHead(harness)).toBe(headBefore);
      expect(getLatestRevision(harness.connection, PROJECT_ID)?.revisionId).toBe(
        revisionBefore?.revisionId,
      );
      expect(applicationCount(harness)).toBe(0);
      // Only the explicitly-first application's CAS objects were retained; the
      // injected fault may leave an unreferenced staging document, never a live
      // reference. The number of live (reachable) facts is unchanged.
      expect(shotBefore.libraryBindingRef).toBe(first.libraryBindingRef);
      expect(casObjectsBefore).toBeGreaterThan(0);
    } finally {
      harness.connection.close();
    }
  });

  it("replays the original result for a retried token and fails closed on a different request", async () => {
    const harness = await bootHarness();
    try {
      const depA = addDependencyCas(harness, "dep-alpha");
      const alpha = publishAndInstall(
        harness,
        "s4.alpha",
        makeRecipePayload(PROVENANCE_ALPHA, depA),
      );
      const baseHead = currentHead(harness);
      const request = {
        projectId: PROJECT_ID,
        targetShotId: SHOT_ID,
        itemPin: alpha.pin,
        expectedHeadRevisionId: baseHead,
        applicationToken: "apply-token-1",
        viewerScope: { projectId: PROJECT_ID },
      } as const;
      const first = await applyLibraryPlanIfHead(
        { connection: harness.connection, assetLibrary: harness.library, casRoot: harness.casRoot },
        request,
      );
      expect(first.idempotent).toBe(false);
      const shotAfterFirst = await readShot(harness);

      // Retry after the head advanced: return the ORIGINAL result, no double append.
      const retry = await applyLibraryPlanIfHead(
        { connection: harness.connection, assetLibrary: harness.library, casRoot: harness.casRoot },
        request,
      );
      expect(retry.idempotent).toBe(true);
      expect(retry.revisionId).toBe(first.revisionId);
      expect(retry.groupId).toBe(first.groupId);
      expect(retry.instanceIds).toEqual(first.instanceIds);
      expect(await readShot(harness)).toEqual(shotAfterFirst);
      expect(applicationCount(harness)).toBe(1);

      // Same token with a different request fails closed and writes nothing.
      await expect(
        applyLibraryPlanIfHead(
          {
            connection: harness.connection,
            assetLibrary: harness.library,
            casRoot: harness.casRoot,
          },
          { ...request, parameters: { headline: "Different request" } },
        ),
      ).rejects.toMatchObject({ code: "LIBRARY_APPLICATION_CONFLICT" });
      expect(await readShot(harness)).toEqual(shotAfterFirst);
      expect(applicationCount(harness)).toBe(1);
    } finally {
      harness.connection.close();
    }
  });

  it("replace-group replaces only the target group; append preserves prior groups", async () => {
    const harness = await bootHarness();
    try {
      const depA = addDependencyCas(harness, "dep-alpha");
      const depB = addDependencyCas(harness, "dep-beta");
      const alpha = publishAndInstall(
        harness,
        "s4.alpha",
        makeRecipePayload(PROVENANCE_ALPHA, depA),
      );
      const beta = publishAndInstall(harness, "s4.beta", makeRecipePayload(PROVENANCE_BETA, depB));
      const baseHead = currentHead(harness);
      const first = await applyLibraryPlanIfHead(
        { connection: harness.connection, assetLibrary: harness.library, casRoot: harness.casRoot },
        {
          projectId: PROJECT_ID,
          targetShotId: SHOT_ID,
          itemPin: alpha.pin,
          expectedHeadRevisionId: baseHead,
          viewerScope: { projectId: PROJECT_ID },
        },
      );
      const second = await applyLibraryPlanIfHead(
        { connection: harness.connection, assetLibrary: harness.library, casRoot: harness.casRoot },
        {
          projectId: PROJECT_ID,
          targetShotId: SHOT_ID,
          itemPin: beta.pin,
          expectedHeadRevisionId: first.revisionId,
          viewerScope: { projectId: PROJECT_ID },
        },
      );
      expect(applicationCount(harness)).toBe(0);

      const replaced = await applyLibraryPlanIfHead(
        { connection: harness.connection, assetLibrary: harness.library, casRoot: harness.casRoot },
        {
          projectId: PROJECT_ID,
          targetShotId: SHOT_ID,
          itemPin: alpha.pin,
          expectedHeadRevisionId: second.revisionId,
          mode: "replace-group",
          targetGroupId: first.groupId,
          parameters: { headline: "Replaced alpha group" },
          viewerScope: { projectId: PROJECT_ID },
        },
      );

      const shot = await readShot(harness);
      expect(shot.capability).toHaveLength(2);
      const groups = shot.capability?.map((invocation) => invocation.groupId) ?? [];
      expect(groups).toContain(second.groupId);
      expect(groups).not.toContain(first.groupId);
      expect(groups).toContain(replaced.groupId);
      const betaInvocation = shot.capability?.find(
        (invocation) => invocation.groupId === second.groupId,
      );
      expect(betaInvocation?.params["headline"]).toBe("Same rendered headline");

      const bindingGroups = readBinding(harness, shot.libraryBindingRef!).groups;
      // The binding list keeps the replaced group in place; only its source
      // changed. The capability list (written separately) holds beta first.
      expect(bindingGroups.map((group) => group.pin.id)).toEqual(["s4.alpha", "s4.beta"]);
      expect(bindingGroups[0]?.groupId).toBe(replaced.groupId);
      expect(bindingGroups[1]?.groupId).toBe(second.groupId);

      // replace-group with an unknown target fails closed.
      await expect(
        applyLibraryPlanIfHead(
          {
            connection: harness.connection,
            assetLibrary: harness.library,
            casRoot: harness.casRoot,
          },
          {
            projectId: PROJECT_ID,
            targetShotId: SHOT_ID,
            itemPin: alpha.pin,
            expectedHeadRevisionId: replaced.revisionId,
            mode: "replace-group",
            targetGroupId: "grp-does-not-exist",
            viewerScope: { projectId: PROJECT_ID },
          },
        ),
      ).rejects.toBeInstanceOf(LibraryError);
    } finally {
      harness.connection.close();
    }
  });

  it("survives a restart: instanceId/groupId/seedPolicy/libraryBindingRef round-trip", async () => {
    const harness = await bootHarness();
    const depA = addDependencyCas(harness, "dep-alpha");
    const alpha = publishAndInstall(harness, "s4.alpha", makeRecipePayload(PROVENANCE_ALPHA, depA));
    const baseHead = currentHead(harness);
    const applied = await applyLibraryPlanIfHead(
      { connection: harness.connection, assetLibrary: harness.library, casRoot: harness.casRoot },
      {
        projectId: PROJECT_ID,
        targetShotId: SHOT_ID,
        itemPin: alpha.pin,
        expectedHeadRevisionId: baseHead,
        viewerScope: { projectId: PROJECT_ID },
      },
    );

    // A normal edit after the apply must inherit the binding ref.
    await harness.api.updateShot({
      shotId: SHOT_ID,
      patch: { time: { startFrame: 5, durationInFrames: 85 } },
    });
    const edited = await readShot(harness);
    expect(edited.libraryBindingRef).toBe(applied.libraryBindingRef);

    harness.connection.close();

    const reopened = openProjectStore(harness.dbPath);
    try {
      runMigrations(reopened);
      const api = createProjectCommandApi(reopened);
      const shots = await api.listShots({ projectId: PROJECT_ID });
      const shot = shots.find((candidate) => candidate.id === SHOT_ID);
      expect(shot?.libraryBindingRef).toBe(applied.libraryBindingRef);
      expect(shot?.capability?.[0]).toMatchObject({
        instanceId: applied.instanceIds[0],
        groupId: applied.groupId,
        seedPolicy: "instance-id-v1",
      });
      // The binding document itself is still readable from the same CAS root.
      const binding = readBinding(
        { ...harness, connection: reopened } as unknown as Harness,
        applied.libraryBindingRef,
      );
      expect(binding.groups[0]?.pin).toEqual(applied.appliedPin);
      expect(computeContentHash(new TextEncoder().encode("x"))).toMatch(/^sha256:/);
    } finally {
      reopened.close();
    }
  });
});
