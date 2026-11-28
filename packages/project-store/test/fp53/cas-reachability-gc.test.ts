// FP53-cas-reachability-gc (ACR-SCENE-STUDIO-001 §2.3): Full 9-category test
// suite covering table/column classification guard, holder probe matrix,
// positive canonical MotionScene v1 recognition allowlist, orphan lifecycle
// with 7-day grace period, read-only dry-run verification, crash/race adoption,
// fail-closed symlink/lock/unclassified guards, boundary guards, and counter-proofs.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CAS_HOLDER_CLASSIFICATION,
  DEFAULT_CAS_GC_GRACE_MS,
  LATEST_SCHEMA_VERSION,
  bindShotScene,
  collectUnreachableCas,
  computeCanonicalCasPath,
  createCasByteStore,
  insertRevision,
  isCanonicalMotionSceneBytes,
  openProjectStore,
  runCasDryRun,
  runMigrations,
  type CasByteStore,
  type ProjectStoreConnection,
} from "../../src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../../..");

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(",")}}`;
}

function makeCanonicalSceneBytes(tag: string, x = 100): Uint8Array {
  const scene = {
    sceneVersion: "1",
    fps: 30,
    nextLayerSeq: 2,
    compositions: {
      main: {
        width: 1920,
        height: 1080,
        durationFrames: 60,
        layers: [
          {
            layerId: "card",
            kind: "shape",
            inFrame: 0,
            outFrame: 60,
            transform: { position: { kind: "static", value: [x, 100] } },
            effects: [],
            source: { shape: "rect", w: 200, h: 120, fill: "#224466" },
          },
          {
            layerId: "label",
            kind: "text",
            inFrame: 0,
            outFrame: 60,
            transform: { position: { kind: "static", value: [120, 120] } },
            effects: [],
            source: { text: tag, fontSize: 32, fill: "#ffffff" },
          },
        ],
      },
    },
  };
  return new TextEncoder().encode(canonicalJson(scene));
}

function setCreatedAt(conn: ProjectStoreConnection, hash: string, iso: string): void {
  conn.db.prepare("UPDATE cas_objects SET created_at = ? WHERE content_hash = ?").run(iso, hash);
}

function listTreeSnapshot(root: string): string[] {
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else {
        const st = statSync(full);
        out.push(`${full.slice(root.length)}:${st.size}`);
      }
    }
  };
  walk(root);
  return out.sort();
}

describe("FP53 CAS Reachability & Conservative Scene GC", () => {
  let tempDir: string;
  let dbPath: string;
  let casRoot: string;
  let conn: ProjectStoreConnection;
  let store: CasByteStore;

  const NOW_MS = Date.parse("2026-11-20T00:00:00.000Z");
  const OLD_ISO = new Date(NOW_MS - DEFAULT_CAS_GC_GRACE_MS - 60_000).toISOString();
  const YOUNG_ISO = new Date(NOW_MS - DEFAULT_CAS_GC_GRACE_MS + 60_000).toISOString();

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "fp53-cas-gc-"));
    dbPath = join(tempDir, "store.sqlite");
    casRoot = join(tempDir, "cas");
    conn = openProjectStore(dbPath);
    runMigrations(conn);
    store = createCasByteStore(conn, casRoot);

    // Seed one project + shot + revision so FK constraints are satisfied for holder probes
    conn.db
      .prepare(
        "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
      )
      .run("proj-1", "1.0", "{}", 1);
    conn.db
      .prepare(
        "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)",
      )
      .run("shot-1", "proj-1", 0, 0, 60);
    // Force `sqlite_sequence` creation by inserting into an AUTOINCREMENT table
    conn.db
      .prepare("INSERT INTO acceptance_refs (shot_id, spec_id, params_json) VALUES (?, ?, ?)")
      .run("shot-1", "spec-init", "{}");
  });

  afterEach(() => {
    try {
      conn.close();
    } catch {
      // ignore if already closed
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("1. Table-coverage guard: covers every (table, column) in v19 schema and fails closed on unclassified columns", async () => {
    expect(LATEST_SCHEMA_VERSION).toBe(27);
    const tables = conn.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC")
      .all() as { name: string }[];
    const livePairs = new Set<string>();
    for (const t of tables) {
      const cols = conn.db.prepare(`PRAGMA table_info("${t.name}")`).all() as {
        name: string;
        type: string;
      }[];
      for (const c of cols) {
        livePairs.add(`${t.name}.${c.name}`);
        const matches = CAS_HOLDER_CLASSIFICATION.filter(
          (x) => x.table === t.name && x.column === c.name,
        );
        expect(matches, `classification count for ${t.name}.${c.name}`).toHaveLength(1);
        expect(matches[0]!.reason.length).toBeGreaterThan(3);
      }
    }
    expect(CAS_HOLDER_CLASSIFICATION).toHaveLength(livePairs.size);

    // Adding an unclassified scratch table/column causes collect to refuse with `cas-gc-unclassified-holder`
    const orphan = store.putObject(makeCanonicalSceneBytes("unclassified-guard"));
    setCreatedAt(conn, orphan.contentHash, OLD_ISO);

    conn.db.exec(
      "CREATE TABLE scratch_unclassified_holder (id INTEGER PRIMARY KEY, mystery_ref TEXT)",
    );
    const dry = runCasDryRun(conn, {
      casRoot,
      readObject: (h) => store.readObject(h),
      now: NOW_MS,
    });
    expect(dry.unclassifiedColumns.map((c) => `${c.table}.${c.column}`)).toEqual([
      "scratch_unclassified_holder.id",
      "scratch_unclassified_holder.mystery_ref",
    ]);

    await expect(
      collectUnreachableCas(conn, {
        casRoot,
        readObject: (h) => store.readObject(h),
        now: NOW_MS,
      }),
    ).rejects.toMatchObject({
      code: "cas-gc-unclassified-holder",
    });
    // Nothing was deleted!
    expect(store.statObject(orphan.contentHash)).not.toBeNull();
  });

  it("2. Holder probe matrix: retains Scene objects referenced by direct columns, snapshots, live markers, provenance, cost free-text, bare digests, and transitive CAS JSON", async () => {
    const rev = insertRevision(conn, {
      projectId: "proj-1",
      snapshot: {
        project: { id: "proj-1", schemaVersion: "1.0", composition: {}, seed: 1 },
        assets: [],
        shots: [],
      },
      parentRevisionId: null,
    });

    const sBinding = store.putObject(makeCanonicalSceneBytes("held-by-binding", 10));
    const sAiBase = store.putObject(makeCanonicalSceneBytes("held-by-ai-base", 20));
    const sLiveMarker = store.putObject(makeCanonicalSceneBytes("held-by-live-marker", 30));
    const sSnapshot = store.putObject(makeCanonicalSceneBytes("held-by-old-snapshot", 40));
    const sProvenance = store.putObject(makeCanonicalSceneBytes("held-by-provenance", 50));
    const sCostNote = store.putObject(makeCanonicalSceneBytes("held-by-cost-note", 60));
    const sBareBackup = store.putObject(makeCanonicalSceneBytes("held-by-bare-digest", 70));
    const sNestedLeaf = store.putObject(makeCanonicalSceneBytes("held-transitively", 80));
    const sOrphanControl = store.putObject(makeCanonicalSceneBytes("truly-orphan", 90));

    // Envelope JSON held by provenance_edges pointing transitively to sNestedLeaf
    const envelope = store.putObject(
      new TextEncoder().encode(
        JSON.stringify({ bundleKind: "review", leaf: sNestedLeaf.contentHash }),
      ),
    );

    for (const rec of [
      sBinding,
      sAiBase,
      sLiveMarker,
      sSnapshot,
      sProvenance,
      sCostNote,
      sBareBackup,
      sNestedLeaf,
      sOrphanControl,
      envelope,
    ]) {
      setCreatedAt(conn, rec.contentHash, OLD_ISO);
    }

    // 1) shot_scene_bindings
    bindShotScene(conn, {
      projectId: "proj-1",
      shotId: "shot-1",
      revisionId: rev.revisionId,
      sceneRef: sBinding.contentHash,
      sceneVersion: "1",
      sceneBytes: sBinding.sizeBytes,
    });
    // 2) scene_ai_bases
    conn.db
      .prepare(
        "INSERT INTO scene_ai_bases (project_id, shot_id, revision_id, scene_ref, updated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("proj-1", "shot-1", rev.revisionId, sAiBase.contentHash, OLD_ISO);
    // 3) live capability_invocations.params_json
    conn.db
      .prepare(
        "INSERT INTO capability_invocations (shot_id, capability_id, version, params_json, time_json) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        "shot-1",
        "motion.scene",
        "1",
        JSON.stringify({
          kind: "scene-ref",
          sceneRef: sLiveMarker.contentHash,
          sceneBytes: sLiveMarker.sizeBytes,
          sceneVersion: "1",
        }),
        "{}",
      );
    // 4) old project_revisions.snapshot_json
    insertRevision(conn, {
      projectId: "proj-1",
      snapshot: {
        project: { id: "proj-1", schemaVersion: "1.0", composition: {}, seed: 1 },
        assets: [],
        shots: [
          {
            id: "shot-1",
            orderIndex: 0,
            startFrame: 0,
            durationFrames: 60,
            capability: [
              {
                capabilityId: "motion.scene",
                version: "1",
                params: {
                  kind: "scene-ref",
                  sceneRef: sSnapshot.contentHash,
                  sceneBytes: sSnapshot.sizeBytes,
                  sceneVersion: "1",
                },
              },
            ],
          },
        ],
      },
      parentRevisionId: rev.revisionId,
    });
    // 5) provenance_edges (both direct sProvenance and envelope -> sNestedLeaf)
    const edgeKinds = (
      conn.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'provenance_edges'").get() as {
        sql: string;
      }
    ).sql;
    const eKind = edgeKinds.match(/edge_kind IN \('([^']+)'/)?.[1] ?? "derived_from";
    const nKind = edgeKinds.match(/from_node_kind IN \('([^']+)'/)?.[1] ?? "asset";
    conn.db
      .prepare(
        "INSERT INTO provenance_edges (edge_kind, from_node_kind, from_node_id, to_node_kind, to_node_id, recorded_at, revision_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        eKind,
        nKind,
        sProvenance.contentHash,
        nKind,
        envelope.contentHash,
        OLD_ISO,
        rev.revisionId,
      );
    // 6) cost_governance_event.note free-text
    const gKind =
      (
        conn.db
          .prepare("SELECT sql FROM sqlite_master WHERE name = 'cost_governance_event'")
          .get() as {
          sql: string;
        }
      ).sql.match(/kind IN \('([^']+)'/)?.[1] ?? "budget_set";
    conn.db
      .prepare(
        "INSERT INTO cost_governance_event (governance_event_id, project_id, kind, note, recorded_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("gov-1", "proj-1", gKind, `retained ref ${sCostNote.contentHash} in note`, OLD_ISO);
    // 7) bare 64-hex digest in legacy_renderer_migrations.backup_sha256
    const dummyDoc = store.putObject(new TextEncoder().encode("// dummy renderer doc"));
    setCreatedAt(conn, dummyDoc.contentHash, OLD_ISO);
    conn.db
      .prepare(
        "INSERT INTO legacy_renderer_migrations (project_id, shot_id, from_renderer_id, to_renderer_id, document_kind, document_ref, backup_sha256, migrated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "proj-1",
        "shot-1",
        "canvas",
        "remotion",
        "tsx",
        dummyDoc.contentHash,
        sBareBackup.contentHash.slice(7),
        OLD_ISO,
      );

    const collected = await collectUnreachableCas(conn, {
      casRoot,
      readObject: (h) => store.readObject(h),
      now: NOW_MS,
    });

    expect(collected.deletedRefs).toEqual([sOrphanControl.contentHash]);
    for (const kept of [
      sBinding,
      sAiBase,
      sLiveMarker,
      sSnapshot,
      sProvenance,
      sCostNote,
      sBareBackup,
      sNestedLeaf,
      envelope,
    ]) {
      expect(store.statObject(kept.contentHash), `retained ${kept.contentHash}`).not.toBeNull();
      expect(() => store.readObject(kept.contentHash)).not.toThrow();
    }
  });

  it("3. Recognition allowlist: retains unreachable gateway receipts, review bundles, toolhost records, assets, renderer/audio/caption docs, evidence, and non-canonical Scene JSON", async () => {
    const gatewayReceipt = store.putObject(
      new TextEncoder().encode(
        JSON.stringify({ kind: "gateway-receipt", provider: "gemini", status: "ok" }),
      ),
    );
    const reviewBundle = store.putObject(
      new TextEncoder().encode(JSON.stringify({ kind: "review-bundle", findings: [] })),
    );
    const toolhostRecord = store.putObject(
      new TextEncoder().encode(
        JSON.stringify({ kind: "toolhost-selection", id: "motion.scene", version: "1" }),
      ),
    );
    const fakePngAsset = store.putObject(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    const rendererDoc = store.putObject(
      new TextEncoder().encode("export default function Comp() { return null; }"),
    );
    const audioDoc = store.putObject(
      new TextEncoder().encode(
        JSON.stringify({ schemaVersion: "1", sampleRateHz: 48000, clips: [] }),
      ),
    );
    const captionDoc = store.putObject(
      new TextEncoder().encode(JSON.stringify({ schemaVersion: "1", language: "zh-CN", cues: [] })),
    );
    // Valid MotionScene structure, but pretty-printed (non-canonical bytes!)
    const nonCanonicalScene = store.putObject(
      new TextEncoder().encode(
        JSON.stringify(
          JSON.parse(new TextDecoder().decode(makeCanonicalSceneBytes("non-canonical"))),
          null,
          2,
        ),
      ),
    );
    expect(isCanonicalMotionSceneBytes(store.readObject(nonCanonicalScene.contentHash))).toBe(
      false,
    );

    for (const obj of [
      gatewayReceipt,
      reviewBundle,
      toolhostRecord,
      fakePngAsset,
      rendererDoc,
      audioDoc,
      captionDoc,
      nonCanonicalScene,
    ]) {
      setCreatedAt(conn, obj.contentHash, OLD_ISO);
    }

    const report = await collectUnreachableCas(conn, {
      casRoot,
      readObject: (h) => store.readObject(h),
      now: NOW_MS,
    });
    expect(report.deletedRefs).toEqual([]);
    expect(report.unrecognisedUnreachableCount).toBe(8);
    for (const obj of [
      gatewayReceipt,
      reviewBundle,
      toolhostRecord,
      fakePngAsset,
      rendererDoc,
      audioDoc,
      captionDoc,
      nonCanonicalScene,
    ]) {
      expect(store.statObject(obj.contentHash)).not.toBeNull();
    }
  });

  it("4. Scene orphan lifecycle: respects 7-day grace period and deletes orphan Scene row + file only after grace", async () => {
    const youngOrphan = store.putObject(makeCanonicalSceneBytes("young-orphan", 1));
    const oldOrphan = store.putObject(makeCanonicalSceneBytes("old-orphan", 2));
    setCreatedAt(conn, youngOrphan.contentHash, YOUNG_ISO);
    setCreatedAt(conn, oldOrphan.contentHash, OLD_ISO);

    const res = await collectUnreachableCas(conn, {
      casRoot,
      readObject: (h) => store.readObject(h),
      now: NOW_MS,
    });

    expect(res.deletedRefs).toEqual([oldOrphan.contentHash]);
    expect(res.youngerThanGraceCount).toBe(1);
    expect(store.statObject(youngOrphan.contentHash)).not.toBeNull();
    expect(store.statObject(oldOrphan.contentHash)).toBeNull();
    expect(existsSync(join(casRoot, computeCanonicalCasPath(oldOrphan.contentHash)))).toBe(false);
  });

  it("5. Dry-run is strictly read-only: SQLite file bytes and CAS file tree are identical before and after", () => {
    const orphan = store.putObject(makeCanonicalSceneBytes("dry-run-orphan"));
    setCreatedAt(conn, orphan.contentHash, OLD_ISO);
    conn.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");

    const dbBefore = readFileSync(dbPath);
    const treeBefore = listTreeSnapshot(casRoot);

    const report = runCasDryRun(conn, {
      casRoot,
      readObject: (h) => store.readObject(h),
      now: NOW_MS,
    });
    expect(report.collectableCount).toBe(1);

    conn.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const dbAfter = readFileSync(dbPath);
    const treeAfter = listTreeSnapshot(casRoot);

    expect(Buffer.compare(dbBefore, dbAfter)).toBe(0);
    expect(treeAfter).toEqual(treeBefore);
  });

  it("6. Crash & concurrent re-put safety: pre-COMMIT quarantine prevents post-COMMIT rmSync from deleting a concurrently re-adopted canonical file", async () => {
    // (a) Crash after COMMIT before quarantine unlink leaves `.tmp-gc-*` temp file (cleaned on next GC after grace) while `putObject` cleanly writes a fresh canonical file
    const bytes = makeCanonicalSceneBytes("crash-after-commit");
    const orphan = store.putObject(bytes);
    setCreatedAt(conn, orphan.contentHash, OLD_ISO);

    await expect(
      collectUnreachableCas(conn, {
        casRoot,
        readObject: (h) => store.readObject(h),
        now: NOW_MS,
        faultHook: (stage) => {
          if (stage === "after-commit-before-unlink") {
            throw new Error("simulated-process-crash");
          }
        },
      }),
    ).rejects.toThrow("simulated-process-crash");

    // DB row is gone; canonical path was moved to `.tmp-gc-*` quarantine inside the TX; lockfile was released
    expect(store.statObject(orphan.contentHash)).toBeNull();
    expect(existsSync(join(casRoot, ".cas-gc.lock"))).toBe(false);
    const relPath = computeCanonicalCasPath(orphan.contentHash).replaceAll("\\", "/");
    expect(existsSync(join(casRoot, relPath))).toBe(false);

    const dry = runCasDryRun(conn, {
      casRoot,
      readObject: (h) => store.readObject(h),
      now: NOW_MS,
    });
    expect(dry.tempFiles.some((f) => f.startsWith(".tmp-gc-"))).toBe(true);

    // Next putObject writes & registers a fresh canonical file cleanly
    const rewritten = store.putObject(bytes);
    expect(rewritten.contentHash).toBe(orphan.contentHash);
    expect(Buffer.from(store.readObject(orphan.contentHash))).toEqual(Buffer.from(bytes));

    // (b) Concurrent re-put in the window right after COMMIT before GC's unlink step MUST NOT lose its canonical file!
    const raceBytes = makeCanonicalSceneBytes("concurrent-reput-after-commit");
    const raceOrphan = store.putObject(raceBytes);
    setCreatedAt(conn, raceOrphan.contentHash, OLD_ISO);

    await collectUnreachableCas(conn, {
      casRoot,
      readObject: (h) => store.readObject(h),
      now: NOW_MS,
      faultHook: (stage) => {
        if (stage === "after-commit-before-unlink") {
          // Writer re-puts the exact same bytes immediately after GC committed DELETE FROM cas_objects!
          store.putObject(raceBytes);
        }
      },
    });

    // Because GC quarantined the old file BEFORE COMMIT and only unlinked its `.tmp-gc-*` quarantine file after COMMIT,
    // the writer's newly created canonical file and DB row are 100% intact and readable!
    expect(store.statObject(raceOrphan.contentHash)).not.toBeNull();
    expect(Buffer.from(store.readObject(raceOrphan.contentHash))).toEqual(Buffer.from(raceBytes));
  });

  it("7. Fail-closed paths: refuses shortened grace period, lockfile contention, unknown schema/snapshot versions, and symlinked object files", async () => {
    await expect(
      collectUnreachableCas(conn, {
        casRoot,
        readObject: (h) => store.readObject(h),
        graceMs: 1_000,
      }),
    ).rejects.toMatchObject({ code: "cas-gc-grace-too-short" });

    // Exclusive `.cas-gc.lock` contention fails closed with `cas-gc-lock-unavailable`
    mkdirSync(casRoot, { recursive: true });
    const lockFile = join(casRoot, ".cas-gc.lock");
    writeFileSync(lockFile, "held-by-other-process\n", "utf8");
    try {
      await expect(
        collectUnreachableCas(conn, {
          casRoot,
          readObject: (h) => store.readObject(h),
          now: NOW_MS,
        }),
      ).rejects.toMatchObject({ code: "cas-gc-lock-unavailable" });
    } finally {
      rmSync(lockFile, { force: true });
    }

    // Unknown `schema_meta` version fails closed with `cas-gc-unclassified-holder`
    conn.db
      .prepare("INSERT INTO schema_meta (version, applied_at) VALUES (?, ?)")
      .run(999, OLD_ISO);
    await expect(
      collectUnreachableCas(conn, {
        casRoot,
        readObject: (h) => store.readObject(h),
        now: NOW_MS,
      }),
    ).rejects.toMatchObject({ code: "cas-gc-unclassified-holder" });
    conn.db.prepare("DELETE FROM schema_meta WHERE version = 999").run();

    // Unknown `snapshot_json` schemaVersion fails closed with `cas-gc-unclassified-holder`
    const badRev = insertRevision(conn, {
      projectId: "proj-1",
      snapshot: {
        schemaVersion: "9.9",
        id: "proj-1",
        composition: {},
        seed: 1,
        assets: [],
        shots: [],
      },
      parentRevisionId: null,
    });
    await expect(
      collectUnreachableCas(conn, {
        casRoot,
        readObject: (h) => store.readObject(h),
        now: NOW_MS,
      }),
    ).rejects.toMatchObject({ code: "cas-gc-unclassified-holder" });
    conn.db
      .prepare("DELETE FROM project_heads WHERE project_id = ? AND revision_id = ?")
      .run("proj-1", badRev.revisionId);
    conn.db.prepare("DELETE FROM project_revisions WHERE revision_id = ?").run(badRev.revisionId);

    // Symlink at canonical path is refused and never followed
    const orphan = store.putObject(makeCanonicalSceneBytes("symlink-target-test"));
    const snapshotBytes = store.readObject(orphan.contentHash);
    setCreatedAt(conn, orphan.contentHash, OLD_ISO);
    const canonicalFile = join(casRoot, computeCanonicalCasPath(orphan.contentHash));
    const outsideTarget = join(tempDir, "outside-precious.txt");
    writeFileSync(outsideTarget, "do-not-delete", "utf8");
    rmSync(canonicalFile);
    symlinkSync(outsideTarget, canonicalFile);

    const res = await collectUnreachableCas(conn, {
      casRoot,
      // Simulate read returning valid bytes during mark, then lstat catching symlink before delete
      readObject: (h) => (h === orphan.contentHash ? snapshotBytes : store.readObject(h)),
      now: NOW_MS,
    });
    expect(res.skippedUnsafeRefs).toContain(orphan.contentHash);
    expect(existsSync(outsideTarget)).toBe(true);
    expect(store.statObject(orphan.contentHash)).not.toBeNull();
  });

  it("8. Boundary guards: neither AgentFacade, MCP tools, nor Workbench modules import collectUnreachableCas or runCasDryRun", () => {
    const checkDirs = [
      join(REPO_ROOT, "packages/core/src/agent-facade"),
      join(REPO_ROOT, "apps/mcp-server/src"),
      join(REPO_ROOT, "apps/mcp-app/src"),
    ];
    const walkTs = (dir: string): string[] => {
      if (!existsSync(dir)) return [];
      const files: string[] = [];
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, ent.name);
        if (ent.isDirectory()) files.push(...walkTs(full));
        else if (ent.name.endsWith(".ts") && !ent.name.endsWith(".test.ts")) files.push(full);
      }
      return files;
    };
    for (const dir of checkDirs) {
      for (const file of walkTs(dir)) {
        const src = readFileSync(file, "utf8");
        expect(src.includes("collectUnreachableCas"), file).toBe(false);
        expect(src.includes("runCasDryRun"), file).toBe(false);
      }
    }

    // Verify reachability query contains no SQL write statements in computeCasReachability
    const gcSrc = readFileSync(
      join(REPO_ROOT, "packages/project-store/src/cas/reachability-gc.ts"),
      "utf8",
    );
    const computeBody = gcSrc.slice(
      gcSrc.indexOf("export function computeCasReachability"),
      gcSrc.indexOf("function samePath"),
    );
    expect(/\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/.test(computeBody)).toBe(false);
  });

  it("9. Counter-proofs: dropping a column from classification or setting test grace=0 triggers the expected sensitivity", async () => {
    const youngOrphan = store.putObject(makeCanonicalSceneBytes("counter-proof-young"));
    setCreatedAt(conn, youngOrphan.contentHash, YOUNG_ISO);

    // (a) Dropping one column from classification reports it as unclassified and refuses collect
    const truncatedClassification = CAS_HOLDER_CLASSIFICATION.slice(0, -1);
    await expect(
      collectUnreachableCas(conn, {
        casRoot,
        readObject: (h) => store.readObject(h),
        classification: truncatedClassification,
        now: NOW_MS,
      }),
    ).rejects.toMatchObject({ code: "cas-gc-unclassified-holder" });

    // (d) With allowShortGraceForTesting + graceMs=0, the young orphan IS collected (proving grace check is non-vacuous)
    const zeroGraceRes = await collectUnreachableCas(conn, {
      casRoot,
      readObject: (h) => store.readObject(h),
      graceMs: 0,
      allowShortGraceForTesting: true,
      now: NOW_MS,
    });
    expect(zeroGraceRes.deletedRefs).toEqual([youngOrphan.contentHash]);
  });
});
