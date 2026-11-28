// FP28-asset-schema-media-cas — real-SQLite + real-filesystem integration
// evidence (ACR-FACTORY-FP28-001 §6; node document §10).
//
// Covers, on a real SQLite(WAL) store, a real CAS root and real source files:
//   * round-trip ingest of real PNG/JPEG/WAV/MP4, restart persistence, and a
//     materialized copy whose bytes hash-equal the original;
//   * disk tampering is detected on read (fail-closed);
//   * oversize, MIME/extension mismatch, truncated header, decode-bomb, path
//     (URL / `..` / link / sensitive / outside-root) and quota negatives each
//     fail closed and store nothing;
//   * migration 014 applied on a COPY of an existing (version-13) database;
//   * a genuine cross-process read of the same database (gated behind MEDIA_E2E=1
//     so the default suite does not spawn processes; run separately per the run
//     prompt real-stack discipline).
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CasByteStoreError,
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  MediaAssetError,
  computeCanonicalCasPath,
  computeContentHash,
  createCasByteStore,
  ingestAsset,
  isKnownAssetReference,
  materializeAsset,
  openProjectStore,
  readAsset,
  runMigrations,
  type AssetKind,
  type MediaAssetErrorCode,
  type ProjectStoreConnection,
} from "../../src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHILD_SCRIPT = join(HERE, "media-restart-child.mjs");
const E2E = process.env["MEDIA_E2E"] === "1";

const PROJECT_ID = "proj-fp28";

// -- synthetic, header-valid media (sniffed, never decoded) -------------------

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(8 + 4 + 4 + 4 + 4 + 4 + 12);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  dv.setUint32(16, width, false);
  dv.setUint32(20, height, false);
  bytes.set([0x49, 0x45, 0x4e, 0x44], 33);
  return bytes;
}

function jpeg(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(2 + 18 + 12 + 2);
  bytes.set([0xff, 0xd8], 0);
  bytes.set(
    [
      0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00,
      0x01, 0x00, 0x00,
    ],
    2,
  );
  const sof = 2 + 18;
  bytes.set([0xff, 0xc0, 0x00, 0x11, 0x08], sof);
  const dv = new DataView(bytes.buffer);
  dv.setUint16(sof + 5, height, false);
  dv.setUint16(sof + 7, width, false);
  bytes[sof + 9] = 0xff;
  bytes[sof + 10] = 0xd9;
  return bytes;
}

function wav(): Uint8Array {
  const bytes = new Uint8Array(16);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x41, 0x56, 0x45], 8);
  return bytes;
}

function mp4(): Uint8Array {
  const bytes = new Uint8Array(16);
  bytes.set([0x00, 0x00, 0x00, 0x18], 0);
  bytes.set([0x66, 0x74, 0x79, 0x70], 4);
  bytes.set([0x69, 0x73, 0x6f, 0x6d], 8);
  return bytes;
}

const ELF = Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00]);

function linkDirectory(target: string, linkPath: string): void {
  symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

const LINK_SUPPORTED: boolean = (() => {
  const base = mkdtempSync(join(tmpdir(), "motion-fp28-link-probe-"));
  try {
    const target = join(base, "target");
    mkdirSync(target);
    linkDirectory(target, join(base, "link"));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
})();

let tempDir: string;
let casRoot: string;
let sourceDir: string;
let workspace: string;
let connection: ProjectStoreConnection;

function storePath(name: string): string {
  return join(tempDir, `${name}.sqlite`);
}

function openMigrated(name: string): ProjectStoreConnection {
  const conn = openProjectStore(storePath(name));
  runMigrations(conn);
  conn.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(PROJECT_ID, "0.1", "{}", 42);
  return conn;
}

function writeSource(name: string, bytes: Uint8Array): string {
  const path = join(sourceDir, name);
  writeFileSync(path, bytes);
  return path;
}

function codeOf(fn: () => unknown): MediaAssetErrorCode {
  try {
    fn();
  } catch (error) {
    if (error instanceof MediaAssetError) return error.code;
    throw error;
  }
  throw new Error("expected the call to throw MediaAssetError");
}

function ingest(
  source: string,
  declaredKind: AssetKind,
  extra: Record<string, unknown> = {},
  maxBytes?: number,
) {
  return ingestAsset(
    connection,
    casRoot,
    { projectId: PROJECT_ID, source, declaredKind, ...extra },
    { allowedSourceRoots: [sourceDir], ...(maxBytes === undefined ? {} : { maxBytes }) },
  );
}

function countRows(table: string): number {
  return (connection.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp28-media-"));
  casRoot = join(tempDir, "cas");
  sourceDir = join(tempDir, "sources");
  workspace = join(tempDir, "workspace");
  mkdirSync(sourceDir);
  mkdirSync(workspace);
  connection = openMigrated("main");
});

afterEach(() => {
  try {
    connection.close();
  } catch {
    // Already closed by a cross-process test.
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP28 media CAS ingest / materialize (real SQLite + real bytes)", () => {
  it("round-trips PNG/JPEG/WAV/MP4, survives a reopen, and materializes a hash-equal copy", () => {
    const cases: ReadonlyArray<{
      readonly name: string;
      readonly kind: AssetKind;
      readonly bytes: Uint8Array;
    }> = [
      { name: "still.png", kind: "image", bytes: png(1920, 1080) },
      { name: "photo.jpg", kind: "image", bytes: jpeg(640, 480) },
      { name: "tone.wav", kind: "audio", bytes: wav() },
      { name: "clip.mp4", kind: "video", bytes: mp4() },
    ];

    const refs: Record<string, string> = {};
    for (const testCase of cases) {
      const source = writeSource(testCase.name, testCase.bytes);
      const admitted = ingest(source, testCase.kind, { license: "CC0", attribution: "Acme" });
      expect(admitted.ref).toBe(computeContentHash(testCase.bytes));
      expect(admitted.sizeBytes).toBe(testCase.bytes.byteLength);
      expect(admitted.created).toBe(true);
      expect(admitted.license).toBe("CC0");
      refs[testCase.name] = admitted.ref;

      // The verified copy hashes to the ORIGINAL file's content address.
      const materialized = materializeAsset(connection, casRoot, {
        projectId: PROJECT_ID,
        assetRef: admitted.ref,
        workspace,
      });
      expect(existsSync(materialized.path)).toBe(true);
      expect(computeContentHash(readFileSync(materialized.path))).toBe(
        computeContentHash(testCase.bytes),
      );
      expect(isKnownAssetReference(connection, admitted.ref)).toBe(true);
    }

    expect(countRows("assets")).toBe(4);
    expect(countRows("cas_assets")).toBe(4);
    expect(countRows("cas_objects")).toBe(4);
    connection.close();

    // Reopen the same on-disk database: the ref still resolves to identical bytes.
    connection = openProjectStore(storePath("main"));
    try {
      const restarted = runMigrations(connection);
      expect(restarted.applied).toEqual([]);
      const still = refs["still.png"]!;
      const row = readAsset(connection, PROJECT_ID, still);
      expect(row?.mediaType).toBe("image/png");
      expect(row?.meta).toMatchObject({ width: 1920, height: 1080 });
      const rematerialized = materializeAsset(connection, casRoot, {
        projectId: PROJECT_ID,
        assetRef: still,
        workspace,
        fileName: "again.png",
      });
      expect(computeContentHash(readFileSync(rematerialized.path))).toBe(still);
    } finally {
      connection.close();
    }
  });

  it("detects on-disk tampering on read and fails closed (hash is integrity, not safety)", () => {
    const bytes = png(64, 64);
    const source = writeSource("tamper.png", bytes);
    const admitted = ingest(source, "image");

    const objectPath = join(casRoot, computeCanonicalCasPath(admitted.ref));
    const onDisk = readFileSync(objectPath);
    onDisk[onDisk.length - 1] = (onDisk[onDisk.length - 1]! + 1) & 0xff; // same length, different bytes
    writeFileSync(objectPath, onDisk);

    // The shared byte store rejects the tampered object on read...
    let caught: unknown;
    try {
      createCasByteStore(connection, casRoot).readObject(admitted.ref);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CasByteStoreError);
    expect((caught as CasByteStoreError).code).toBe("hash-mismatch");
    // ...and the materializer never hands out the tampered bytes.
    expect(
      codeOf(() =>
        materializeAsset(connection, casRoot, {
          projectId: PROJECT_ID,
          assetRef: admitted.ref,
          workspace,
        }),
      ),
    ).toBe("MATERIALIZE_HASH_MISMATCH");
    expect(existsSync(join(workspace, `${admitted.ref.slice(7)}.png`))).toBe(false);
  });

  it("refuses an oversize stream while streaming and stores nothing", () => {
    const source = writeSource("big.png", png(1920, 1080));
    expect(codeOf(() => ingest(source, "image", {}, 4))).toBe("INGEST_TOO_LARGE");
    expect(countRows("assets")).toBe(0);
    expect(countRows("cas_objects")).toBe(0);
  });

  it("judges by the header, never the extension or the declared MIME", () => {
    // An ELF payload named ".png" declared as an image.
    const spoof = writeSource("fake.png", ELF);
    expect(codeOf(() => ingest(spoof, "image", { declaredMimeType: "image/png" }))).toBe(
      "INGEST_MIME_MISMATCH",
    );
    // A real PNG whose declaration says JPEG.
    const real = writeSource("real.png", png(8, 8));
    expect(codeOf(() => ingest(real, "image", { declaredMimeType: "image/jpeg" }))).toBe(
      "INGEST_MIME_MISMATCH",
    );
    // A truncated header matches nothing.
    const truncated = writeSource("tiny.png", Uint8Array.from([0x89, 0x50, 0x4e]));
    expect(codeOf(() => ingest(truncated, "image"))).toBe("INGEST_MIME_MISMATCH");
    expect(countRows("assets")).toBe(0);
    expect(countRows("cas_objects")).toBe(0);
  });

  it("refuses a decompression-bomb image without decoding it", () => {
    const bomb = writeSource("bomb.png", png(60_000, 60_000));
    expect(codeOf(() => ingest(bomb, "image"))).toBe("INGEST_DECODE_LIMIT");
    expect(countRows("cas_objects")).toBe(0);
  });

  it("refuses path violations: URL, `..`, link, sensitive directory, outside root", () => {
    const file = writeSource("ok.png", png(8, 8));
    expect(codeOf(() => ingest("http://example.com/ok.png", "image"))).toBe("INGEST_PATH_DENIED");
    expect(codeOf(() => ingest(`${sourceDir}${sep}..${sep}escape.png`, "image"))).toBe(
      "INGEST_PATH_DENIED",
    );
    expect(codeOf(() => ingest(join(sourceDir, "missing.png"), "image"))).toBe(
      "INGEST_SOURCE_MISSING",
    );

    const sensitiveDir = join(sourceDir, ".ssh");
    mkdirSync(sensitiveDir);
    const sensitive = join(sensitiveDir, "key.png");
    writeFileSync(sensitive, png(8, 8));
    expect(codeOf(() => ingest(sensitive, "image"))).toBe("INGEST_PATH_DENIED");

    const outside = join(tempDir, "outside.png");
    writeFileSync(outside, png(8, 8));
    expect(codeOf(() => ingest(outside, "image"))).toBe("INGEST_PATH_DENIED");

    // A real file under the allowed root still works (the negative above is load-bearing).
    expect(ingest(file, "image").ref).toBe(computeContentHash(png(8, 8)));
  });

  it.skipIf(!LINK_SUPPORTED)("refuses a source that traverses a directory link", () => {
    const realDir = join(sourceDir, "real");
    mkdirSync(realDir);
    writeFileSync(join(realDir, "photo.png"), png(8, 8));
    linkDirectory(realDir, join(sourceDir, "link"));
    expect(codeOf(() => ingest(join(sourceDir, "link", "photo.png"), "image"))).toBe(
      "INGEST_PATH_DENIED",
    );
  });

  it("aborts an ingest that exceeds the wall-clock quota (I-4)", () => {
    const source = writeSource("slow.png", png(1920, 1080));
    let tick = 0;
    const now = (): number => {
      tick += 1000;
      return tick;
    };
    // 0 ms budget with a monotonically advancing clock: the first loop check trips.
    expect(
      codeOf(() =>
        ingestAsset(
          connection,
          casRoot,
          { projectId: PROJECT_ID, source, declaredKind: "image" },
          { allowedSourceRoots: [sourceDir], maxWallClockMs: 0, now },
        ),
      ),
    ).toBe("INGEST_QUOTA");
    expect(countRows("cas_objects")).toBe(0);
  });

  it("refuses to materialize an asset that was never admitted for the project", () => {
    const bytes = png(8, 8);
    const source = writeSource("x.png", bytes);
    const admitted = ingest(source, "image");
    expect(
      codeOf(() =>
        materializeAsset(connection, casRoot, {
          projectId: "other-project",
          assetRef: admitted.ref,
          workspace,
        }),
      ),
    ).toBe("MATERIALIZE_NOT_ADMITTED");
    expect(
      codeOf(() =>
        materializeAsset(connection, casRoot, {
          projectId: PROJECT_ID,
          assetRef: `sha256:${"f".repeat(64)}`,
          workspace,
        }),
      ),
    ).toBe("MATERIALIZE_NOT_ADMITTED");
  });

  it("requires a schemaHash for a data asset and records the extended fields", () => {
    const source = writeSource("table.csv", new TextEncoder().encode("a,b,c\n1,2,3\n"));
    expect(codeOf(() => ingest(source, "data"))).toBe("INGEST_INVALID_INPUT");
    const schemaHash = `sha256:${"d".repeat(64)}`;
    const admitted = ingest(source, "data", { dataSchemaHash: schemaHash });
    expect(admitted.kind).toBe("data");
    expect(admitted.mediaType).toBe("text/csv");
    const row = readAsset(connection, PROJECT_ID, admitted.ref);
    expect(row?.schemaHash).toBe(schemaHash);
    expect(row?.source).toEqual({ type: "local-file", ref: "table.csv" });
  });

  it("applies migration 014 on a copy of an existing version-13 database", () => {
    const sourcePath = storePath("existing-v13");
    const existing = openProjectStore(sourcePath);
    try {
      const legacy = runMigrations(
        existing,
        MIGRATIONS.filter((migration) => migration.version <= 13),
      );
      expect(legacy.toVersion).toBe(13);
      existing.db
        .prepare(
          "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
        )
        .run(PROJECT_ID, "0.1", "{}", 42);
      existing.db
        .prepare("INSERT INTO assets (id, project_id, kind, uri, meta_json) VALUES (?, ?, ?, ?, ?)")
        .run(`sha256:${"e".repeat(64)}`, PROJECT_ID, "image", "file:///legacy.png", "{}");
    } finally {
      existing.close();
    }

    const copyPath = storePath("copy-v13");
    copyFileSync(sourcePath, copyPath);

    const copy = openProjectStore(copyPath);
    try {
      const upgraded = runMigrations(copy);
      expect(upgraded.fromVersion).toBe(13);
      expect(upgraded.toVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(LATEST_SCHEMA_VERSION).toBe(27);
      expect(upgraded.applied).toEqual([
        "014-asset-schema-media-cas",
        "015-shot-boundary-transition",
        "016-caption-track-revision",
        "017-shot-media-binding",
        "018-shot-scene-binding",
        "019-scene-edit-journal",
        "020-brand-kits",
        "021-generation-jobs",
        "022-production-runs",
        "generation-jobs-audio",
        "library-installations",
        "025-shot-library-bindings",
        "026-production-fencing-and-stages",
        "027-extraction-outbox",
      ]);

      const columns = (
        copy.db.prepare("PRAGMA table_info(assets)").all() as unknown as Array<{ name: string }>
      ).map((row) => row.name);
      for (const column of [
        "source_type",
        "source_ref",
        "license",
        "attribution",
        "schema_hash",
        "media_type",
        "size_bytes",
        "created_at",
      ]) {
        expect(columns).toContain(column);
      }

      // The pre-existing asset is intact and reads back as a legacy (un-ingested) row.
      const legacyRow = readAsset(copy, PROJECT_ID, `sha256:${"e".repeat(64)}`);
      expect(legacyRow?.kind).toBe("image");
      expect(legacyRow?.mediaType).toBeNull();
    } finally {
      copy.close();
    }
  });
});

describe.skipIf(!E2E)("FP28 media CAS cross-process restart (MEDIA_E2E=1)", () => {
  it("a separate process re-reads the database and re-hashes the stored object", () => {
    const bytes = png(16, 16);
    const source = writeSource("cross.png", bytes);
    const admitted = ingest(source, "image");
    connection.close();

    const stdout = execFileSync(
      process.execPath,
      [CHILD_SCRIPT, storePath("main"), casRoot, PROJECT_ID, admitted.ref],
      { encoding: "utf8" },
    );
    const observed = JSON.parse(stdout) as {
      projectId: string;
      ref: string;
      sizeBytes: number;
      recomputed: string;
      mediaType: string;
    };
    expect(observed.projectId).toBe(PROJECT_ID);
    expect(observed.ref).toBe(admitted.ref);
    expect(observed.recomputed).toBe(admitted.ref);
    expect(observed.sizeBytes).toBe(bytes.byteLength);
    expect(observed.mediaType).toBe("image/png");
  });
});
