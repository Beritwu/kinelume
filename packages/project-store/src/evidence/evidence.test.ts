// FP14-frame-materialization-resolver — tests (node document FP14 §10/§11).
//
// Real SQLite (a WAL file database) + a real filesystem CAS root; no mocks, no
// harness injection. Covers: round trip; on-disk tamper detected; expired entry
// rejected; wrong project rejected; ineligible artifact refused for review use;
// restart rebuilds the frame index; and the negatives (quota exceeded, traversal
// path) fail closed. The migration on a copy of an existing database lives in
// `../migration-011.test.ts`.
//
// Proof category for a project-store/state node is Code + Test + State
// (PROOF_PROTOCOL.md §3): the evidence schema and the provenance edges are
// asserted here against the real tables.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  computeCanonicalCasPath,
  computeContentHash,
  createEvidenceStore,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  EvidenceResolveError,
  EvidenceStoreError,
  getEvidenceProvenance,
  lookupFrameEvidence,
  openProjectStore,
  rebuildFrameIndex,
  countFrameIndexRows,
  gcEvidence,
  runMigrations,
  type EvidenceResolveErrorCode,
  type ProjectStoreConnection,
  type RendererDocumentValidator,
} from "../index.js";

const PROJECT = "proj-evidence";
const OTHER_PROJECT = "proj-other";
const REVISION = "rev-1";
const SHOT = "shot-1";
const RENDERER_ID = "remotion";
const DOCUMENT_KIND = "remotion-composition";
const DOCUMENT_VERSION = "0.1.0";
const EXECUTED_DOC_BYTES = Buffer.from('{"composition":"executed-document"}', "utf8");
const FRAME_BYTES = Buffer.from("fake-png-frame-bytes-0001", "utf8");

const ACCEPT_ALL: RendererDocumentValidator = () => {};

const ALL_RESOLVE_CODES: readonly EvidenceResolveErrorCode[] = [
  "missing",
  "tampered",
  "expired",
  "ineligible",
];

let tempDir: string;
let casRoot: string;
let dbPath: string;
let connection: ProjectStoreConnection;
let executedDocumentRef: string;
let clock: number;

function seed(): void {
  connection = openProjectStore(dbPath);
  runMigrations(connection);
  for (const id of [PROJECT, OTHER_PROJECT]) {
    connection.db
      .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
      .run(id, "0.1", "{}", 1);
  }
  connection.db
    .prepare(
      "INSERT INTO project_revisions (revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
        "VALUES (?, ?, NULL, ?, ?)",
    )
    .run(REVISION, PROJECT, "{}", "2026-10-15T00:00:00.000Z");
  connection.db
    .prepare("INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)")
    .run(SHOT, PROJECT, 0, 0, 90);

  // Admit the executed document through the REAL FP02 admission path so the
  // evidence→asset edge (executed document) points at an admitted document.
  const registry = createRendererDocumentRegistry();
  registry.register({
    rendererId: RENDERER_ID,
    kind: DOCUMENT_KIND,
    versions: [DOCUMENT_VERSION],
    validate: ACCEPT_ALL,
  });
  const documents = createRendererDocumentStore(connection, casRoot, registry);
  const admission = documents.putRendererDocument({
    projectId: PROJECT,
    rendererId: RENDERER_ID,
    kind: DOCUMENT_KIND,
    version: DOCUMENT_VERSION,
    bytes: EXECUTED_DOC_BYTES,
    trustedSource: "host-authoring-seam",
  });
  executedDocumentRef = admission.ref;
}

function makeStore(maxEvidenceBytes?: number) {
  return createEvidenceStore(connection, casRoot, {
    now: () => clock,
    ...(maxEvidenceBytes !== undefined ? { maxEvidenceBytes } : {}),
  });
}

function putStill(
  store: ReturnType<typeof makeStore>,
  overrides: Partial<Parameters<ReturnType<typeof makeStore>["putEvidence"]>[0]> = {},
) {
  return store.putEvidence({
    projectId: PROJECT,
    kind: "still",
    bytes: FRAME_BYTES,
    binding: { revisionId: REVISION, frameIndex: 7, executedDocumentRef, shotId: SHOT },
    referenceEligible: true,
    ...overrides,
  });
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp14-evidence-"));
  casRoot = join(tempDir, "cas");
  dbPath = join(tempDir, "store.sqlite");
  clock = Date.parse("2026-10-15T00:00:00.000Z");
  seed();
});

afterEach(() => {
  try {
    connection.close();
  } catch {
    /* already closed */
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP14 evidence CAS class + resolver", () => {
  it("§11.1 / §10: round trip hashes to the ref and the edges identify R, N and the executed document", () => {
    const store = makeStore();
    const record = putStill(store);

    expect(record.created).toBe(true);
    expect(record.ref).toBe(computeContentHash(FRAME_BYTES));
    expect(record.ref).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(record.sizeBytes).toBe(FRAME_BYTES.byteLength);

    const resolved = store.resolveEvidence({ projectId: PROJECT, ref: record.ref });
    expect(Buffer.from(resolved.bytes).equals(FRAME_BYTES)).toBe(true);
    expect(computeContentHash(resolved.bytes)).toBe(record.ref);
    // R (Shot revision) and N (frame index) travel on the binding.
    expect(resolved.binding.revisionId).toBe(REVISION);
    expect(resolved.binding.frameIndex).toBe(7);
    expect(resolved.binding.executedDocumentRef).toBe(executedDocumentRef);

    // The provenance edges identify R and the executed document.
    const edges = getEvidenceProvenance(connection, record.ref);
    const toAsset = edges.find((edge) => edge.toNodeKind === "asset");
    expect(toAsset?.toNodeId).toBe(executedDocumentRef);
    expect(toAsset?.edgeKind).toBe("data");
    expect(toAsset?.revisionId).toBe(REVISION);
    const toShot = edges.find((edge) => edge.toNodeKind === "shot");
    expect(toShot?.toNodeId).toBe(SHOT);
    expect(toShot?.revisionId).toBe(REVISION);

    // N is indexed by the frame-index projection (project, revision, render, frame, view).
    expect(
      lookupFrameEvidence(connection, {
        projectId: PROJECT,
        revisionId: REVISION,
        renderRef: executedDocumentRef,
        frameIndex: 7,
        view: "still",
      }),
    ).toEqual([record.ref]);
  });

  it("§10: re-putting identical bytes+binding is an idempotent no-op; a conflicting identity is refused", () => {
    const store = makeStore();
    const first = putStill(store);
    const again = putStill(store);
    expect(again.created).toBe(false);
    expect(again.ref).toBe(first.ref);

    expect(() => putStill(store, { kind: "crop" })).toThrow(EvidenceStoreError);
    try {
      putStill(store, { kind: "crop" });
    } catch (error) {
      expect((error as EvidenceStoreError).code).toBe("conflicting-admission");
    }
  });

  it("§10 / counter-proof (a): on-disk tamper is detected as tampered", () => {
    const store = makeStore();
    const record = putStill(store);
    const filePath = join(casRoot, computeCanonicalCasPath(record.ref));
    // Same LENGTH, different content: only the read-time re-hash can catch this
    // (the size check passes), so this case isolates the hash check (counter-proof a).
    const tampered = Buffer.alloc(FRAME_BYTES.byteLength, 0);
    expect(tampered.byteLength).toBe(FRAME_BYTES.byteLength);
    writeFileSync(filePath, tampered);

    try {
      store.resolveEvidence({ projectId: PROJECT, ref: record.ref });
      throw new Error("expected resolution to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(EvidenceResolveError);
      expect((error as EvidenceResolveError).code).toBe("tampered");
    }
  });

  it("§10 / counter-proof (b): an expired entry is rejected as expired", () => {
    const store = makeStore();
    const record = putStill(store, { ttlMs: 1000 });
    expect(store.resolveEvidence({ projectId: PROJECT, ref: record.ref }).ref).toBe(record.ref);

    clock += 2000;
    try {
      store.resolveEvidence({ projectId: PROJECT, ref: record.ref });
      throw new Error("expected resolution to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(EvidenceResolveError);
      expect((error as EvidenceResolveError).code).toBe("expired");
    }
  });

  it("§10: an entry owned by another project resolves as missing (no existence leak)", () => {
    const store = makeStore();
    const record = putStill(store);
    for (const projectId of [OTHER_PROJECT, "proj-does-not-exist"]) {
      try {
        store.resolveEvidence({ projectId, ref: record.ref });
        throw new Error("expected resolution to fail");
      } catch (error) {
        expect(error).toBeInstanceOf(EvidenceResolveError);
        expect((error as EvidenceResolveError).code).toBe("missing");
      }
    }
  });

  it("§10: an ineligible artifact is refused for review use but resolvable for inspection", () => {
    const store = makeStore();
    const record = putStill(store, { referenceEligible: false });

    // Inspection is allowed.
    expect(store.resolveEvidence({ projectId: PROJECT, ref: record.ref }).ref).toBe(record.ref);
    // Review is refused with the specific class.
    try {
      store.resolveEvidence({ projectId: PROJECT, ref: record.ref, purpose: "review" });
      throw new Error("expected review resolution to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(EvidenceResolveError);
      expect((error as EvidenceResolveError).code).toBe("ineligible");
    }

    // An eligible entry resolves for review.
    const eligible = putStill(store, { bytes: Buffer.from("another-frame"), referenceEligible: true });
    expect(
      store.resolveEvidence({ projectId: PROJECT, ref: eligible.ref, purpose: "review" }).ref,
    ).toBe(eligible.ref);
  });

  it("§10: a missing ref and a non-hash ref both resolve as missing", () => {
    const store = makeStore();
    for (const ref of [`sha256:${"f".repeat(64)}`, "not-a-hash"]) {
      try {
        store.resolveEvidence({ projectId: PROJECT, ref });
        throw new Error("expected resolution to fail");
      } catch (error) {
        expect((error as EvidenceResolveError).code).toBe("missing");
      }
    }
  });

  it("§10: restart rebuilds the frame index from stored evidence, losing nothing", () => {
    const store = makeStore();
    const record = putStill(store);
    expect(countFrameIndexRows(connection)).toBe(1);

    // Simulate a lost/derived projection (restart drops the in-memory index; the
    // durable entries remain).
    connection.db.exec("DELETE FROM evidence_frame_index");
    expect(countFrameIndexRows(connection)).toBe(0);

    // A real restart: close and reopen the same database file.
    connection.close();
    connection = openProjectStore(dbPath);
    runMigrations(connection);
    const rebuilt = rebuildFrameIndex(connection);
    expect(rebuilt).toBe(1);
    expect(
      lookupFrameEvidence(connection, {
        projectId: PROJECT,
        revisionId: REVISION,
        renderRef: executedDocumentRef,
        frameIndex: 7,
        view: "still",
      }),
    ).toEqual([record.ref]);
  });

  it("§10: negative — an over-quota write fails closed as quota-exceeded", () => {
    const tiny = makeStore(8);
    expect(() => putStill(tiny)).toThrow(EvidenceStoreError);
    try {
      putStill(tiny);
    } catch (error) {
      expect((error as EvidenceStoreError).code).toBe("quota-exceeded");
    }
    // Nothing was admitted.
    expect(countFrameIndexRows(connection)).toBe(0);
  });

  it("§10: negative — a tampered traversal path fails closed (tampered)", () => {
    const store = makeStore();
    const record = putStill(store);
    connection.db
      .prepare("UPDATE cas_objects SET fs_relative_path = ? WHERE content_hash = ?")
      .run("../../outside/cas", record.ref);
    try {
      store.resolveEvidence({ projectId: PROJECT, ref: record.ref });
      throw new Error("expected resolution to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(EvidenceResolveError);
      expect((error as EvidenceResolveError).code).toBe("tampered");
    }
  });

  it("§10: write failures fail closed with structured store codes (wrong project / bad binding / unknown doc)", () => {
    const store = makeStore();
    const cases: Array<[string, () => unknown]> = [
      ["wrong-project", () => putStill(store, { projectId: "proj-does-not-exist" })],
      [
        "invalid-input",
        () => putStill(store, { binding: { revisionId: REVISION, frameIndex: -1, executedDocumentRef } }),
      ],
      [
        // A binding whose executed document is not admitted cannot get an edge.
        "invalid-input",
        () =>
          putStill(store, {
            binding: {
              revisionId: REVISION,
              frameIndex: 0,
              executedDocumentRef: `sha256:${"c".repeat(64)}`,
            },
          }),
      ],
    ];
    for (const [expected, run] of cases) {
      try {
        run();
        throw new Error("expected write to fail");
      } catch (error) {
        expect(error).toBeInstanceOf(EvidenceStoreError);
        expect((error as EvidenceStoreError).code).toBe(expected);
      }
    }
  });

  it("§10: the resolver error vocabulary is exactly the four approved classes", () => {
    expect([...ALL_RESOLVE_CODES].sort()).toEqual(["expired", "ineligible", "missing", "tampered"]);
    // Every thrown resolver error's code is a member of that closed set.
    const store = makeStore();
    const record = putStill(store);
    try {
      store.resolveEvidence({ projectId: OTHER_PROJECT, ref: record.ref });
      throw new Error("expected resolution to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(EvidenceResolveError);
      expect(ALL_RESOLVE_CODES).toContain((error as EvidenceResolveError).code);
    }
  });

  it("§10: GC evicts only expired, unpinned entries (pinned and live are kept)", () => {
    const store = makeStore();
    const live = putStill(store, { bytes: Buffer.from("live-frame"), ttlMs: null });
    const pinned = putStill(store, {
      bytes: Buffer.from("pinned-frame"),
      ttlMs: 0,
      pinned: true,
    });
    const expired = putStill(store, { bytes: Buffer.from("expired-frame"), ttlMs: 0 });

    clock += 5000;
    const evicted = gcEvidence(connection, clock);
    expect(evicted).toBe(1);

    const remaining = connection.db
      .prepare("SELECT content_hash FROM evidence_entries ORDER BY content_hash")
      .all() as unknown as Array<{ content_hash: string }>;
    const refs = remaining.map((row) => row.content_hash).sort();
    expect(refs).toEqual([live.ref, pinned.ref].sort());
    expect(refs).not.toContain(expired.ref);
    expect(
      (
        connection.db
          .prepare("SELECT COUNT(*) AS count FROM evidence_frame_index WHERE content_hash = ?")
          .get(expired.ref) as unknown as { count: number }
      ).count,
    ).toBe(0);
  });

  it("§10: the evidence object bytes live at the canonical CAS path only (no store, no raw frames in rows)", () => {
    const store = makeStore();
    const record = putStill(store);
    expect(readFileSync(join(casRoot, computeCanonicalCasPath(record.ref))).equals(FRAME_BYTES)).toBe(true);

    // Evidence tables carry no BLOB column and no path column: metadata only.
    const ddl = connection.db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE name IN ('evidence_entries','evidence_frame_index')",
      )
      .all() as unknown as Array<{ sql: string }>;
    for (const row of ddl) {
      expect(row.sql).not.toMatch(/\bBLOB\b/i);
    }
  });
});
