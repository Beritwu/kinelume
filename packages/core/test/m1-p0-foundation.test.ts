// M1 (P0 Foundation Fixes) — AC-04, AC-05, AC-11 regression tests.
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  EVIDENCE_KINDS,
  bindShotMedia,
  computeCanonicalCasPath,
  createEvidenceStore,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  gcEvidence,
  getProjectHead,
  ingestAsset,
  insertRevision,
  openProjectStore,
  resolveEffectiveShotMediaBindings,
  runMigrations,
} from "@motion/project-store";
import { afterEach, describe, expect, it } from "vitest";

import { createProjectCommandApi } from "../src/commands/index.js";
import {
  CapabilityPackError,
  PACK_MANIFEST_SCHEMA_VERSION,
  computeMemberContentHash,
  computePackContentHash,
  createCapabilityPackHost,
} from "../src/pack-manifest/index.js";
import { createToolHostRegistry, defineToolHostEntry } from "../src/toolhost/index.js";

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

// Minimal 1x1 valid PNG bytes
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex",
);

describe("M1 (P0) — AC-05: explicit evidence retention, readability past TTL, and GC safety", () => {
  it("upgrades expiring/expired-but-intact evidence, survives TTL+GC, is idempotent, and rejects missing bytes", async () => {
    const dir = makeTempDir("vm-m1-ac05-");
    const dbPath = join(dir, "store.sqlite");
    const casRoot = join(dir, "cas");
    const conn = openProjectStore(dbPath);
    runMigrations(conn);
    try {
      const api = createProjectCommandApi(conn);
      const created = await api.createProject({
        id: "proj-ac05",
        name: "AC05",
        composition: { width: 1280, height: 720, fps: 30, durationInFrames: 90 },
        seed: 1,
        capabilities: [],
        renderer: { id: "remotion", version: "4.0.533" },
      });

      const projectId = created.id;
      const revId = getProjectHead(conn, projectId)!.revisionId;
      const docBytes = new TextEncoder().encode("export const x = 1;");
      const docRegistry = createRendererDocumentRegistry();
      docRegistry.register({
        rendererId: "remotion",
        kind: "remotion-composition",
        versions: ["1"],
        validate: () => undefined,
      });
      const docStore = createRendererDocumentStore(conn, casRoot, docRegistry);
      const docRef = docStore.putRendererDocument({
        projectId,
        rendererId: "remotion",
        kind: "remotion-composition",
        version: "1",
        bytes: docBytes,
        trustedSource: "host-test-doc",
      }).ref;

      let clockMs = 1_000_000;
      const store = createEvidenceStore(conn, casRoot, { now: () => clockMs, defaultTtlMs: 1_000 });
      const rec = store.putEvidence({
        projectId,
        kind: EVIDENCE_KINDS[0],
        bytes: TINY_PNG,
        binding: {
          revisionId: revId,
          frameIndex: 0,
          executedDocumentRef: docRef,
          view: "frame",
        },
        referenceEligible: true,
        pinned: false,
        ttlMs: 1_000,
      });

      // Advance past original TTL — before retain, resolve throws expired
      clockMs = 1_005_000;
      expect(() => store.resolveEvidence({ projectId, ref: rec.ref })).toThrow(/expired/);

      // Retain verifies physical bytes exist and upgrades to pinned + no expiry
      const retained = store.retainEvidence({ projectId, ref: rec.ref });
      expect(retained.pinned).toBe(true);
      expect(retained.expiresAt).toBeNull();
      expect(retained.upgraded).toBe(true);

      // Idempotent second call
      const retainedAgain = store.retainEvidence({ projectId, ref: rec.ref });
      expect(retainedAgain.upgraded).toBe(false);

      // Now readable past original TTL AND untouched by GC
      expect(gcEvidence(conn, clockMs + 999_999)).toBe(0);
      const resolved = store.resolveEvidence({ projectId, ref: rec.ref });
      expect(resolved.bytes.byteLength).toBe(TINY_PNG.byteLength);

      // Missing physical bytes cannot be retained (fail-closed)
      const rec2 = store.putEvidence({
        projectId,
        kind: EVIDENCE_KINDS[0],
        bytes: Buffer.concat([TINY_PNG, Buffer.from([1, 2, 3])]),
        binding: {
          revisionId: revId,
          frameIndex: 1,
          executedDocumentRef: docRef,
          view: "frame",
        },
        referenceEligible: true,
        pinned: false,
        ttlMs: 1_000,
      });
      unlinkSync(join(casRoot, computeCanonicalCasPath(rec2.ref)));
      expect(() => store.retainEvidence({ projectId, ref: rec2.ref })).toThrow();
    } finally {
      conn.close();
    }
  });
});

describe("M1 (P0) — AC-04: effective shot media dependencies exclude replaced assets and keep carried-forward assets", () => {
  it("resolves replaced vs carried-forward media bindings along revision lineage", async () => {
    const dir = makeTempDir("vm-m1-ac04-");
    const dbPath = join(dir, "store.sqlite");
    const casRoot = join(dir, "cas");
    const srcA = join(dir, "a.png");
    const srcB = join(dir, "b.png");
    writeFileSync(srcA, TINY_PNG);
    writeFileSync(srcB, Buffer.concat([TINY_PNG, Buffer.from([0x00])]));

    const conn = openProjectStore(dbPath);
    runMigrations(conn);
    try {
      const api = createProjectCommandApi(conn);
      const created = await api.createProject({
        id: "proj-ac04",
        name: "AC04",
        composition: { width: 1280, height: 720, fps: 30, durationInFrames: 90 },
        seed: 2,
        capabilities: [],
        renderer: { id: "remotion", version: "4.0.533" },
      });
      const projectId = created.id;
      const head0 = getProjectHead(conn, projectId)!.revisionId;
      await api.createShot({
        projectId,
        id: "shot-1",
        expectedHeadRevisionId: head0,
        order: 0,
        time: { startFrame: 0, durationInFrames: 60 },
        renderer: {
          rendererId: "remotion",
          document: { kind: "remotion-composition", ref: `sha256:${"d".repeat(64)}` },
        },
        acceptance: [],
        params: {},
      });
      const r1Rev = insertRevision(conn, {
        projectId,
        parentRevisionId: head0,
        snapshot: { step: 1 } as never,
      }).revisionId;
      const r2Rev = insertRevision(conn, {
        projectId,
        parentRevisionId: r1Rev,
        snapshot: { step: 2 } as never,
      }).revisionId;
      const r3Rev = insertRevision(conn, {
        projectId,
        parentRevisionId: r2Rev,
        snapshot: { step: 3 } as never,
      }).revisionId;

      const assetA = ingestAsset(
        conn,
        casRoot,
        {
          projectId,
          source: srcA,
          declaredKind: "image",
          license: "CC0-1.0",
          attribution: "test-A",
        },
        { allowedSourceRoots: [dir] },
      );
      const assetB = ingestAsset(
        conn,
        casRoot,
        {
          projectId,
          source: srcB,
          declaredKind: "image",
          license: "CC0-1.0",
          attribution: "test-B",
        },
        { allowedSourceRoots: [dir] },
      );

      bindShotMedia(conn, {
        projectId,
        shotId: "shot-1",
        revisionId: r1Rev,
        assetRef: assetA.ref,
      });
      bindShotMedia(conn, {
        projectId,
        shotId: "shot-1",
        revisionId: r3Rev,
        assetRef: assetB.ref,
      });

      // At r2 (no rebind), effective bindings carry forward A from r1
      const atR2 = resolveEffectiveShotMediaBindings(conn, "shot-1", {
        projectId,
        asOfRevisionId: r2Rev,
      });
      expect(atR2.map((b) => b.assetRef)).toEqual([assetA.ref]);

      // At r3 (replaced with B), effective bindings contain ONLY B (no stale A)
      const atR3 = resolveEffectiveShotMediaBindings(conn, "shot-1", {
        projectId,
        asOfRevisionId: r3Rev,
      });
      expect(atR3.map((b) => b.assetRef)).toEqual([assetB.ref]);
    } finally {
      conn.close();
    }
  });
});

describe("M1 (P0) — AC-11: atomic PackHost installation (no partial activation on conflict/forbidden producer)", () => {
  it("leaves registry untouched when a later component or producer fails preflight", () => {
    const registry = createToolHostRegistry();
    registry.registerEntry(
      defineToolHostEntry({
        id: "producer.existing",
        kind: "producer",
        version: "1.0.0",
        inputSchema: { fields: [] },
        caps: { maxBytes: 1024, maxWallClockMs: 1000, capabilities: [] },
        effectClass: "cas-output",
        outOfProcess: true,
        deterministic: true,
        hostBinding: "builtin",
      }),
    );

    const host = createCapabilityPackHost({ registry });
    const compInput = {
      kind: "component" as const,
      id: "content.code",
      version: "1",
      implementationStatus: "wired" as const,
      checks: ["c1"],
      hostBinding: "content.code",
      inputSchema: { fields: [] },
      caps: { maxBytes: 1024, maxWallClockMs: 500, capabilities: [] },
      effectClass: "frame-pure" as const,
      deterministic: true as const,
    };
    const badProdInput = {
      kind: "producer" as const,
      id: "producer.unknown-forbidden",
      version: "1.0.0",
      implementationStatus: "wired" as const,
      checks: ["c1"],
      inputSchema: { fields: [] },
      caps: { maxBytes: 1024, maxWallClockMs: 500, capabilities: [] },
      effectClass: "cas-output" as const,
      deterministic: true as const,
      hostBinding: "builtin",
    };
    const goodProdInput = { ...badProdInput, id: "producer.existing" };
    const check = {
      id: "c1",
      ref: "packages/core/test/m1-p0-foundation.test.ts",
      contentHash: `sha256:${"e".repeat(64)}`,
    };
    const basePack = {
      schemaVersion: PACK_MANIFEST_SCHEMA_VERSION,
      packId: "pack-atomic-fail",
      version: "1",
      root: "packs/atomic",
      licence: { name: "MIT", attribution: "test" },
      tools: [],
      knowledge: [],
      assets: [],
      checks: [check],
      components: [{ ...compInput, contentHash: computeMemberContentHash(compInput) }],
    };
    const badPackBody = {
      ...basePack,
      producers: [{ ...badProdInput, contentHash: computeMemberContentHash(badProdInput) }],
    };
    const badManifest = {
      ...badPackBody,
      contentHash: computePackContentHash(badPackBody),
    };

    expect(() => host.installPack(badManifest)).toThrow(CapabilityPackError);
    // Component #1 MUST NOT have leaked into the registry
    expect(host.registry.has("content.code")).toBe(false);
    expect(host.installedPackIds()).toEqual([]);

    // Valid pack installs cleanly
    const goodPackBody = {
      ...basePack,
      packId: "pack-atomic-ok",
      producers: [{ ...goodProdInput, contentHash: computeMemberContentHash(goodProdInput) }],
    };
    const goodManifest = {
      ...goodPackBody,
      contentHash: computePackContentHash(goodPackBody),
    };
    const receipt = host.installPack(goodManifest);
    expect(receipt.packId).toBe("pack-atomic-ok");
    expect(host.registry.has("content.code")).toBe(true);
  });
});
