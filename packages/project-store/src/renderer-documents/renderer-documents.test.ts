// FP02-document-cas-resolver-registry — tests.
//
// Covers node document §10 (Tests Required) items 1-7 and 9 and §11 Acceptance
// Criteria, with a REAL SQLite database and a REAL filesystem CAS root (no
// mocks). All test files live under `src/**` per the frozen root vitest.config.ts
// discovery.
//
// The scenarios: round trip; one physical object for the same bytes viewed as a
// generic asset and as a renderer document; cross-project membership refusal;
// the full fail-closed error matrix (hash mismatch, wrong kind/version,
// unregistered kind, unsafe path/size/archive materialization,
// membership-not-from-admission, legacy declaration, missing bytes); unknown
// kinds stored only as generic blobs; restart persistence; idempotent writes;
// and migration 007 on a version-6 database copy.
//
// FP02-FIX-01 adds: the two audit junction probes (a canonical bucket directory
// replaced by a link must not let an admission write escape, nor a resolution
// read through it) on a REAL filesystem link (junction on Windows, directory
// symlink elsewhere; skipped with a visible skip, never silently passed, where
// the OS or permissions refuse it), and the required kind `validate` gate
// (invalid bytes rejected before any membership, valid bytes admitted, a
// registration without a validator refused).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CAS_CATEGORIES,
  LATEST_SCHEMA_VERSION,
  MAX_RENDERER_DOCUMENT_BYTES,
  MIGRATIONS,
  RendererDocumentError,
  computeCanonicalCasPath,
  computeCasPath,
  computeContentHash,
  createCasByteStore,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  openProjectStore,
  runMigrations,
  sha256Prefixed,
  type ProjectStoreConnection,
  type RendererDocumentErrorCode,
  type RendererDocumentKindRegistration,
  type RendererDocumentRegistry,
  type RendererDocumentStore,
  type RendererDocumentValidator,
} from "../index.js";

const DOC_A = Buffer.from('export const A = "document A";\n', "utf8");
const DOC_B = Buffer.from('export const B = "document B";\n', "utf8");
const ZIP_BYTES = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]),
  Buffer.from("not-a-real-archive"),
]);

const PROJECT_A = "proj-a";
const PROJECT_B = "proj-b";
const PROJECT_C = "proj-c";
const PROJECT_MISSING = "proj-missing";
const RENDERER_ID = "remotion";
const DOCUMENT_KIND = "remotion-composition";
const DOCUMENT_VERSION = "0.1.0";

/** A validator that accepts every byte (the existing scenarios test non-format behavior). */
const ACCEPT_ALL: RendererDocumentValidator = () => {};

/** A deliberately strict test validator: bytes must be the `test-doc` JSON document. */
const TEST_RENDERER_ID = "test-renderer";
const TEST_KIND = "test-document";
const TEST_VERSION = "1.0.0";
const TEST_VALID_BYTES = Buffer.from('{"schema":"test-doc","body":"ok"}', "utf8");
const TEST_INVALID_BYTES = new Uint8Array([0, 1, 2, 3, 4, 5]);
const testDocumentValidator: RendererDocumentValidator = (bytes, { version }) => {
  if (version !== TEST_VERSION) {
    throw new Error(`unsupported test-document version ${JSON.stringify(version)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw new Error("bytes are not JSON");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as { schema?: unknown }).schema !== "test-doc"
  ) {
    throw new Error('JSON does not declare schema "test-doc"');
  }
};

let tempDir: string;
let casRoot: string;
let dbPath: string;
let connection: ProjectStoreConnection;

function makeRegistry(
  versions: readonly string[] = [DOCUMENT_VERSION],
  validate: RendererDocumentValidator = ACCEPT_ALL,
): RendererDocumentRegistry {
  const registry = createRendererDocumentRegistry();
  registry.register({ rendererId: RENDERER_ID, kind: DOCUMENT_KIND, versions, validate });
  return registry;
}

function makeTestDocumentRegistry(): RendererDocumentRegistry {
  const registry = createRendererDocumentRegistry();
  registry.register({
    rendererId: TEST_RENDERER_ID,
    kind: TEST_KIND,
    versions: [TEST_VERSION],
    validate: testDocumentValidator,
  });
  return registry;
}

function makeStore(
  registry: RendererDocumentRegistry = makeRegistry(),
  casRootOverride: string = casRoot,
): RendererDocumentStore {
  return createRendererDocumentStore(connection, casRootOverride, registry);
}

function admit(
  store: RendererDocumentStore,
  bytes: Uint8Array,
  overrides: Partial<{
    projectId: string;
    rendererId: string;
    kind: string;
    version: string;
    trustedSource: string;
  }> = {},
): ReturnType<RendererDocumentStore["putRendererDocument"]> {
  return store.putRendererDocument({
    projectId: PROJECT_A,
    rendererId: RENDERER_ID,
    kind: DOCUMENT_KIND,
    version: DOCUMENT_VERSION,
    bytes,
    trustedSource: "host-authoring-seam",
    ...overrides,
  });
}

/** Every regular file under `casRoot`, as `/`-separated relative paths. */
function physicalObjects(root: string = casRoot): string[] {
  if (!existsSync(root)) return [];
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else found.push(relative(root, path).split(sep).join("/"));
    }
  };
  walk(root);
  return found.sort();
}

function countRows(table: string): number {
  const row = connection.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as unknown as {
    n: number;
  };
  return row.n;
}

/**
 * Inserts a real `projects` row. FP02-FIX-01 (finding C): admission and
 * resolution are project-scoped, so the tests must use projects that exist.
 */
function insertProject(id: string): void {
  connection.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(id, "0.1", "{}", 1);
}

/** Creates a directory link (junction on Windows, symlink elsewhere). */
function linkDirectory(target: string, linkPath: string): void {
  symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

/**
 * True when this environment lets the test create a directory link. The audit
 * junction probes are skipped (not silently passed) where the OS or user
 * permissions refuse it; a skip is visible in the vitest summary.
 */
const JUNCTION_SUPPORTED: boolean = (() => {
  const base = mkdtempSync(join(tmpdir(), "motion-fp02-link-probe-"));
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

function expectDocumentError(fn: () => unknown, code: RendererDocumentErrorCode): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught, `expected a RendererDocumentError with code "${code}"`).toBeInstanceOf(
    RendererDocumentError,
  );
  expect((caught as RendererDocumentError).code).toBe(code);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp02-"));
  casRoot = join(tempDir, "cas");
  dbPath = join(tempDir, "store.sqlite");
  connection = openProjectStore(dbPath);
  runMigrations(connection);
  for (const id of [PROJECT_A, PROJECT_B, PROJECT_C]) insertProject(id);
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP02 renderer document CAS admission and resolution", () => {
  it("§10.1: admits bytes, resolves them, and the returned bytes hash to the ref", () => {
    const store = makeStore();
    const admission = admit(store, DOC_A);

    expect(admission.ref).toBe(computeContentHash(DOC_A));
    expect(admission.created).toBe(true);
    expect(admission.sizeBytes).toBe(DOC_A.byteLength);

    const resolved = store.resolveRendererDocument({ projectId: PROJECT_A, ref: admission.ref });
    expect(computeContentHash(resolved.bytes)).toBe(admission.ref);
    expect(Buffer.from(resolved.bytes).equals(DOC_A)).toBe(true);
    expect(resolved).toMatchObject({
      ref: admission.ref,
      projectId: PROJECT_A,
      rendererId: RENDERER_ID,
      kind: DOCUMENT_KIND,
      version: DOCUMENT_VERSION,
      sizeBytes: DOC_A.byteLength,
    });

    expect(countRows("cas_objects")).toBe(1);
    expect(countRows("renderer_document_admissions")).toBe(1);
    expect(countRows("project_renderer_documents")).toBe(1);
  });

  it("§10.2: the same bytes as a generic asset and as a renderer document give exactly ONE physical object and two views", () => {
    const byteStore = createCasByteStore(connection, casRoot);
    const blob = byteStore.putObject(DOC_A);

    // The generic-asset metadata view (FP28 owns real asset ingest; here the
    // legacy `cas_assets` row is arranged directly as the second view).
    connection.db
      .prepare(
        "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) VALUES (?, ?, ?, ?)",
      )
      .run(
        blob.contentHash,
        "image",
        computeCasPath(blob.contentHash, CAS_CATEGORIES.assets),
        "2026-10-08T00:00:00.000Z",
      );

    const store = makeStore();
    const admission = admit(store, DOC_A);

    expect(admission.ref).toBe(blob.contentHash);
    expect(admission.created).toBe(false); // zero copy: the object already existed
    expect(physicalObjects()).toEqual([computeCanonicalCasPath(admission.ref)]);
    expect(existsSync(join(casRoot, computeCasPath(admission.ref, CAS_CATEGORIES.assets)))).toBe(
      false,
    );

    expect(countRows("cas_objects")).toBe(1);
    expect(countRows("cas_assets")).toBe(1);
    expect(countRows("renderer_document_admissions")).toBe(1);
    expect(countRows("project_renderer_documents")).toBe(1);
    expect(store.resolveRendererDocument({ projectId: PROJECT_A, ref: admission.ref }).ref).toBe(
      admission.ref,
    );
  });

  it("§10.3: identical bytes in projects A and B are stored once; project C without membership cannot resolve", () => {
    const store = makeStore();
    const inA = admit(store, DOC_A, { projectId: PROJECT_A });
    const inB = admit(store, DOC_A, { projectId: PROJECT_B });

    expect(inB.ref).toBe(inA.ref);
    expect(inB.created).toBe(false);
    expect(physicalObjects()).toHaveLength(1);
    expect(countRows("project_renderer_documents")).toBe(2);
    expect(store.resolveRendererDocument({ projectId: PROJECT_A, ref: inA.ref }).ref).toBe(inA.ref);
    expect(store.resolveRendererDocument({ projectId: PROJECT_B, ref: inA.ref }).ref).toBe(inA.ref);

    expectDocumentError(
      () => store.resolveRendererDocument({ projectId: PROJECT_C, ref: inA.ref }),
      "wrong-project",
    );
  });

  it("§10.4: on-disk tampering fails closed as hash-mismatch and delivers no bytes", () => {
    const store = makeStore();
    const admission = admit(store, DOC_A);
    const tampered = Buffer.from(DOC_A);
    tampered[0] = 0x66; // same length, different bytes

    writeFileSync(join(casRoot, computeCanonicalCasPath(admission.ref)), tampered);
    expectDocumentError(
      () => store.resolveRendererDocument({ projectId: PROJECT_A, ref: admission.ref }),
      "hash-mismatch",
    );
  });

  it("§10.4: an unsupported version and a binding-identity disagreement fail closed as wrong-kind-or-version", () => {
    const store = makeStore();
    expectDocumentError(() => admit(store, DOC_A, { version: "9.9.9" }), "wrong-kind-or-version");

    const admission = admit(store, DOC_A);
    expectDocumentError(
      () =>
        store.resolveRendererDocument({
          projectId: PROJECT_A,
          ref: admission.ref,
          expected: { rendererId: "canvas", kind: "canvas-scene" },
        }),
      "wrong-kind-or-version",
    );

    // The registry keeps the kind but has moved past the admitted version.
    const upgraded = makeStore(makeRegistry(["2.0.0"]));
    expectDocumentError(
      () => upgraded.resolveRendererDocument({ projectId: PROJECT_A, ref: admission.ref }),
      "wrong-kind-or-version",
    );
  });

  it("§10.4: an unregistered kind fails closed as unregistered-kind", () => {
    const admission = admit(makeStore(), DOC_A);
    const emptyRegistry = createRendererDocumentRegistry();
    const storeWithoutResolver = makeStore(emptyRegistry);
    expectDocumentError(
      () =>
        storeWithoutResolver.resolveRendererDocument({ projectId: PROJECT_A, ref: admission.ref }),
      "unregistered-kind",
    );
  });

  it("§10.4: a tampered path or size fails closed as unsafe and delivers no bytes", () => {
    const admission = admit(makeStore(), DOC_A);

    connection.db
      .prepare("UPDATE cas_objects SET fs_relative_path = ? WHERE content_hash = ?")
      .run("../../escape", admission.ref);
    expectDocumentError(
      () => makeStore().resolveRendererDocument({ projectId: PROJECT_A, ref: admission.ref }),
      "unsafe",
    );

    connection.db
      .prepare("UPDATE cas_objects SET fs_relative_path = ?, size_bytes = ? WHERE content_hash = ?")
      .run(computeCanonicalCasPath(admission.ref), MAX_RENDERER_DOCUMENT_BYTES + 1, admission.ref);
    expectDocumentError(
      () => makeStore().resolveRendererDocument({ projectId: PROJECT_A, ref: admission.ref }),
      "unsafe",
    );
  });

  it("§10.4: a hostile archive is refused at admission and at materialization as unsafe", () => {
    const store = makeStore();
    expectDocumentError(() => admit(store, ZIP_BYTES), "unsafe");
    expect(countRows("cas_objects")).toBe(0);
    expect(physicalObjects()).toEqual([]);

    // A hash-correct archive can still exist as a generic blob; raw admission
    // rows (bypassing the admission pipeline) must not make it executable.
    const byteStore = createCasByteStore(connection, casRoot);
    const blob = byteStore.putObject(ZIP_BYTES);
    connection.db
      .prepare(
        "INSERT INTO renderer_document_admissions " +
          "(project_id, renderer_id, document_kind, document_version, content_hash, source, admitted_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        PROJECT_A,
        RENDERER_ID,
        DOCUMENT_KIND,
        DOCUMENT_VERSION,
        blob.contentHash,
        "raw-insert",
        "2026-10-08T00:00:00.000Z",
      );
    const admissionId = (
      connection.db
        .prepare("SELECT admission_id FROM renderer_document_admissions WHERE content_hash = ?")
        .get(blob.contentHash) as unknown as { admission_id: number }
    ).admission_id;
    connection.db
      .prepare(
        "INSERT INTO project_renderer_documents (project_id, content_hash, admission_id, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(PROJECT_A, blob.contentHash, admissionId, "2026-10-08T00:00:00.000Z");

    expectDocumentError(
      () => store.resolveRendererDocument({ projectId: PROJECT_A, ref: blob.contentHash }),
      "unsafe",
    );
  });

  it("§10.4: a membership row inserted without admission is rejected as membership-not-from-admission", () => {
    const store = makeStore();
    const admission = admit(store, DOC_A);
    connection.db
      .prepare("DELETE FROM project_renderer_documents WHERE project_id = ?")
      .run(PROJECT_A);
    connection.db
      .prepare(
        "INSERT INTO project_renderer_documents (project_id, content_hash, admission_id, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(PROJECT_A, admission.ref, 999_999, "2026-10-08T00:00:00.000Z");

    expectDocumentError(
      () => store.resolveRendererDocument({ projectId: PROJECT_A, ref: admission.ref }),
      "membership-not-from-admission",
    );
  });

  it("§10.4: missing bytes are not-found; a generic blob without membership is not-found; a declaration is legacy-document", () => {
    const store = makeStore();
    const admission = admit(store, DOC_A);
    rmSync(join(casRoot, computeCanonicalCasPath(admission.ref)));
    expectDocumentError(
      () => store.resolveRendererDocument({ projectId: PROJECT_A, ref: admission.ref }),
      "not-found",
    );

    const blob = createCasByteStore(connection, casRoot).putObject(DOC_B);
    expectDocumentError(
      () => store.resolveRendererDocument({ projectId: PROJECT_A, ref: blob.contentHash }),
      "not-found",
    );

    const legacyRef = sha256Prefixed("core-agent-facade:initial-document:shot-1:canvas");
    expectDocumentError(
      () => store.resolveRendererDocument({ projectId: PROJECT_A, ref: legacyRef }),
      "legacy-document",
    );
  });

  it("§10.5: an unknown executable kind is not registered; its bytes exist only as a generic blob", () => {
    const store = makeStore();
    expectDocumentError(
      () => admit(store, DOC_A, { kind: "mystery-document" }),
      "unregistered-kind",
    );
    expect(countRows("cas_objects")).toBe(0);
    expect(physicalObjects()).toEqual([]);

    const blob = createCasByteStore(connection, casRoot).putObject(DOC_A);
    expect(countRows("cas_objects")).toBe(1);
    expectDocumentError(
      () => store.resolveRendererDocument({ projectId: PROJECT_A, ref: blob.contentHash }),
      "not-found",
    );
  });

  it("§10.6: admitted documents survive a close/reopen of the database and CAS", () => {
    const admission = admit(makeStore(), DOC_A);
    connection.close();

    connection = openProjectStore(dbPath);
    runMigrations(connection); // idempotent: already at version 7

    const resolved = makeStore().resolveRendererDocument({
      projectId: PROJECT_A,
      ref: admission.ref,
    });
    expect(computeContentHash(resolved.bytes)).toBe(admission.ref);
    expect(Buffer.from(resolved.bytes).equals(DOC_A)).toBe(true);
  });

  it("§10.7: distinct documents give distinct refs; writing an existing hash is an idempotent no-op", () => {
    const byteStore = createCasByteStore(connection, casRoot);
    const first = byteStore.putObject(DOC_A);
    const filePath = join(casRoot, computeCanonicalCasPath(first.contentHash));
    const mtimeBefore = statSync(filePath).mtimeMs;

    const second = byteStore.putObject(DOC_A);
    expect(second.contentHash).toBe(first.contentHash);
    expect(statSync(filePath).mtimeMs).toBe(mtimeBefore);
    expect(physicalObjects()).toHaveLength(1);

    expect(byteStore.putObject(DOC_B).contentHash).not.toBe(first.contentHash);

    const store = makeStore();
    const admitted = admit(store, DOC_A);
    const reAdmitted = admit(store, DOC_A);
    expect(reAdmitted.ref).toBe(admitted.ref);
    expect(reAdmitted.admissionId).toBe(admitted.admissionId);
    expect(reAdmitted.created).toBe(false);
    expect(countRows("cas_objects")).toBe(2);
    expect(countRows("renderer_document_admissions")).toBe(1);
    expect(physicalObjects()).toHaveLength(2);
  });

  it("§10.9 / §11.2: migration 007 applies additively on a version-6 database and preserves existing rows", () => {
    const legacyDbPath = join(tempDir, "legacy-v6.sqlite");
    const legacyAsset = `sha256:${"ab".repeat(32)}`;

    const versionSix = openProjectStore(legacyDbPath);
    const applied = runMigrations(
      versionSix,
      MIGRATIONS.filter((migration) => migration.version <= 6),
    );
    expect(applied.toVersion).toBe(6);
    versionSix.db
      .prepare(
        "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
      )
      .run("legacy-project", "0.1", "{}", 1);
    versionSix.db
      .prepare(
        "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) VALUES (?, ?, ?, ?)",
      )
      .run(
        legacyAsset,
        "image",
        computeCasPath(legacyAsset, CAS_CATEGORIES.assets),
        "2026-10-08T00:00:00.000Z",
      );
    versionSix.close();

    const upgraded = openProjectStore(legacyDbPath);
    try {
      // This probe isolates FP02's 007 on top of a version-6 database. FP31's
      // 008-cost-governance and FP03's 009-shot-parent-rev are now the highest
      // registered migrations (the integrated tree applies 007, 008 then 009 in
      // ascending order), so the global LATEST_SCHEMA_VERSION is 9 while this
      // check still exercises 007 alone.
      const result = runMigrations(
        upgraded,
        MIGRATIONS.filter((migration) => migration.version <= 7),
      );
      expect(result.fromVersion).toBe(6);
      expect(result.toVersion).toBe(7);
      expect(result.applied).toEqual(["007-renderer-document-registry"]);
      // FP14's ACR-FACTORY-FP14-001 appends 011-evidence-cas, so the global
      // latest is 11 while this probe still isolates 007.
      expect(LATEST_SCHEMA_VERSION).toBe(27);

      const projectRow = upgraded.db
        .prepare("SELECT id FROM projects WHERE id = ?")
        .get("legacy-project") as unknown as { id: string } | undefined;
      expect(projectRow?.id).toBe("legacy-project");
      const assetRow = upgraded.db
        .prepare("SELECT fs_relative_path FROM cas_assets WHERE content_hash = ?")
        .get(legacyAsset) as unknown as { fs_relative_path: string } | undefined;
      expect(assetRow?.fs_relative_path).toBe(computeCasPath(legacyAsset, CAS_CATEGORIES.assets));

      const tables = (
        upgraded.db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as unknown as Array<{ name: string }>
      ).map((row) => row.name);
      for (const table of [
        "cas_objects",
        "renderer_document_admissions",
        "project_renderer_documents",
      ]) {
        expect(tables).toContain(table);
      }
    } finally {
      upgraded.close();
    }
  });

  it("§10.2 (derived view): computeCasPath stays a pure alias of the canonical path", () => {
    const hash = computeContentHash(DOC_A);
    expect(computeCasPath(hash, CAS_CATEGORIES.assets)).toBe(
      `${CAS_CATEGORIES.assets}/${computeCanonicalCasPath(hash)}`,
    );
  });

  it.skipIf(!JUNCTION_SUPPORTED)(
    "§A.1 (FP02-FIX-01 audit probe 1): a junction bucket cannot redirect an admission write outside the CAS root",
    () => {
      const canonical = computeCanonicalCasPath(computeContentHash(DOC_A));
      const bucket = canonical.slice(0, 2);
      const outside = join(tempDir, "outside-write");
      mkdirSync(outside, { recursive: true });
      mkdirSync(casRoot, { recursive: true });
      linkDirectory(outside, join(casRoot, bucket));

      expectDocumentError(() => admit(makeStore(), DOC_A), "unsafe");
      expect(countRows("cas_objects")).toBe(0);
      expect(countRows("renderer_document_admissions")).toBe(0);
      expect(countRows("project_renderer_documents")).toBe(0);
      // Nothing escaped through the junction into the target directory.
      expect(readdirSync(outside)).toEqual([]);
    },
  );

  it.skipIf(!JUNCTION_SUPPORTED)(
    "§A.2 (FP02-FIX-01 audit probe 2): a junction bucket swapped in after admission cannot be read through",
    () => {
      const store = makeStore();
      const admission = admit(store, DOC_A);
      const canonical = computeCanonicalCasPath(admission.ref);
      const bucket = canonical.slice(0, 2);
      const remainder = canonical.slice(3);

      // Move the real object out, replace its bucket with a junction to it.
      const outside = join(tempDir, "outside-read");
      mkdirSync(outside, { recursive: true });
      renameSync(join(casRoot, canonical), join(outside, remainder));
      rmSync(join(casRoot, bucket), { recursive: true, force: true });
      linkDirectory(outside, join(casRoot, bucket));

      // The bytes really are reachable through the junction, but the resolver
      // must refuse to follow it and must not return them.
      expect(Buffer.from(readFileSync(join(outside, remainder))).equals(DOC_A)).toBe(true);
      expectDocumentError(
        () => store.resolveRendererDocument({ projectId: PROJECT_A, ref: admission.ref }),
        "unsafe",
      );
    },
  );

  it("§B.1 (FP02-FIX-01): invalid bytes for a registered kind are rejected before any membership and leave an existing generic object unchanged", () => {
    const store = createRendererDocumentStore(connection, casRoot, makeTestDocumentRegistry());

    // [0,1,2,3,4,5] with the kind registered: rejected, nothing written.
    expectDocumentError(
      () =>
        store.putRendererDocument({
          projectId: PROJECT_A,
          rendererId: TEST_RENDERER_ID,
          kind: TEST_KIND,
          version: TEST_VERSION,
          bytes: TEST_INVALID_BYTES,
          trustedSource: "host-authoring-seam",
        }),
      "wrong-kind-or-version",
    );
    expect(countRows("cas_objects")).toBe(0);
    expect(countRows("renderer_document_admissions")).toBe(0);
    expect(countRows("project_renderer_documents")).toBe(0);
    expect(physicalObjects()).toEqual([]);

    // The same bytes exist already as a generic blob: admission must still be
    // rejected, must not create a membership, and must not touch the object.
    const byteStore = createCasByteStore(connection, casRoot);
    const blob = byteStore.putObject(TEST_INVALID_BYTES);
    const canonicalPath = join(casRoot, computeCanonicalCasPath(blob.contentHash));
    const mtimeBefore = statSync(canonicalPath).mtimeMs;
    expect(countRows("cas_objects")).toBe(1);

    expectDocumentError(
      () =>
        store.putRendererDocument({
          projectId: PROJECT_A,
          rendererId: TEST_RENDERER_ID,
          kind: TEST_KIND,
          version: TEST_VERSION,
          bytes: TEST_INVALID_BYTES,
          trustedSource: "host-authoring-seam",
        }),
      "wrong-kind-or-version",
    );
    expect(countRows("cas_objects")).toBe(1);
    expect(statSync(canonicalPath).mtimeMs).toBe(mtimeBefore);
    expect(
      Buffer.from(byteStore.readObject(blob.contentHash)).equals(Buffer.from(TEST_INVALID_BYTES)),
    ).toBe(true);
    expect(countRows("renderer_document_admissions")).toBe(0);
    expect(countRows("project_renderer_documents")).toBe(0);
  });

  it("§B.2 (FP02-FIX-01): valid bytes pass the registered kind validator and create exactly one membership", () => {
    const store = createRendererDocumentStore(connection, casRoot, makeTestDocumentRegistry());
    const admission = store.putRendererDocument({
      projectId: PROJECT_A,
      rendererId: TEST_RENDERER_ID,
      kind: TEST_KIND,
      version: TEST_VERSION,
      bytes: TEST_VALID_BYTES,
      trustedSource: "host-authoring-seam",
    });
    expect(admission.ref).toBe(computeContentHash(TEST_VALID_BYTES));
    expect(countRows("cas_objects")).toBe(1);
    expect(countRows("renderer_document_admissions")).toBe(1);
    expect(countRows("project_renderer_documents")).toBe(1);

    const resolved = store.resolveRendererDocument({ projectId: PROJECT_A, ref: admission.ref });
    expect(Buffer.from(resolved.bytes).equals(TEST_VALID_BYTES)).toBe(true);
  });

  it("§B.3 (FP02-FIX-01): a registration without a validate hook is refused", () => {
    const registry = createRendererDocumentRegistry();
    expect(() =>
      registry.register({
        rendererId: TEST_RENDERER_ID,
        kind: TEST_KIND,
        versions: [TEST_VERSION],
      } as unknown as RendererDocumentKindRegistration),
    ).toThrow(TypeError);
  });

  it("§C.1 (FP02-FIX-01): admission for a project that does not exist is refused and writes nothing", () => {
    const store = makeStore();
    expectDocumentError(
      () =>
        store.putRendererDocument({
          projectId: PROJECT_MISSING,
          rendererId: RENDERER_ID,
          kind: DOCUMENT_KIND,
          version: DOCUMENT_VERSION,
          bytes: DOC_A,
          trustedSource: "host-authoring-seam",
        }),
      "wrong-project",
    );
    expect(countRows("cas_objects")).toBe(0);
    expect(countRows("renderer_document_admissions")).toBe(0);
    expect(countRows("project_renderer_documents")).toBe(0);
    expect(physicalObjects()).toEqual([]);
  });

  it("§C.2 (FP02-FIX-01): resolution for a project that does not exist is refused", () => {
    const store = makeStore();
    const admission = admit(store, DOC_A); // admitted for PROJECT_A

    // A ref admitted to another project is already refused as wrong-project.
    expectDocumentError(
      () => store.resolveRendererDocument({ projectId: PROJECT_MISSING, ref: admission.ref }),
      "wrong-project",
    );

    // A ref admitted nowhere would otherwise classify as legacy-document; only
    // the project-existence check makes this wrong-project, so this assertion is
    // the detector for finding C on the resolution path.
    const unknownRef = sha256Prefixed(
      "core-agent-facade:initial-document:missing-project:remotion",
    );
    expectDocumentError(
      () => store.resolveRendererDocument({ projectId: PROJECT_MISSING, ref: unknownRef }),
      "wrong-project",
    );
  });

  it("§C.3 (FP02-FIX-01): migration 007 references projects(id), so a raw membership for a missing project is rejected by the database", () => {
    expect(() =>
      connection.db
        .prepare(
          "INSERT INTO project_renderer_documents (project_id, content_hash, admission_id, created_at) " +
            "VALUES (?, ?, ?, ?)",
        )
        .run(PROJECT_MISSING, computeContentHash(DOC_A), 1, "2026-10-09T00:00:00.000Z"),
    ).toThrow();
  });
});
