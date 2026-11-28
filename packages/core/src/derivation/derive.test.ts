// FP29-derivatives-license-binding — `deriveAsset` unit tests
// (ACR-FACTORY-FP29-001 §6 item 1; node document §10).
//
// Real SQLite store + a real ingested CAS asset. A fake {@link DerivationRunner}
// (the injected seam) writes a valid container header per recipe so the derivative
// is admitted through the REAL FP28 `ingestAsset` path. Covers: the AI-12
// provenance edge names the source hash; the receipt records the executed
// materialized copy's hash; byte-determinism for the deterministic recipes and the
// recorded nondeterminism flag for `video.format.webm`; and every negative
// (unknown recipe, non-CAS input, missing/cross-project parent) fails closed.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  getEdgesFrom,
  ingestAsset,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  DerivationError,
  type DerivationInvocation,
  type DerivationRunResult,
  type DerivationRunner,
} from "./index.js";
import { deriveAsset } from "./derive.js";

const PROJECT_A = "proj-derive-a";
const PROJECT_B = "proj-derive-b";
const REVISION_A = `sha256:${"1".repeat(64)}`;
const REVISION_B = `sha256:${"2".repeat(64)}`;
const AT = "2026-03-03T00:00:00.000Z";

let tempDir: string;
let casRoot: string;
let sourceDir: string;
let workspace: string;
let connection: ProjectStoreConnection;

/** A minimal container header that the I-10 sniffer admits for the given recipe. */
function headerBytes(format: string, salt: number): Uint8Array {
  const bytes = new Uint8Array(24);
  if (format === "mp4") bytes.set([0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 4);
  else if (format === "webm") bytes.set([0x1a, 0x45, 0xdf, 0xa3], 0);
  else if (format === "wav") {
    bytes.set([0x52, 0x49, 0x46, 0x46], 0);
    bytes.set([0x57, 0x41, 0x56, 0x45], 8);
  }
  bytes[20] = salt & 0xff;
  bytes[21] = (salt >> 8) & 0xff;
  return bytes;
}

/** A fake runner that writes a valid container header; nondeterministic for webm. */
function makeRunner(options: { readonly fail?: boolean; readonly writeOutput?: boolean } = {}): DerivationRunner {
  let call = 0;
  return {
    describe: () => ({ kind: "fake", command: "fake-kinocut" }),
    run: async (invocation: DerivationInvocation): Promise<DerivationRunResult> => {
      call += 1;
      if (options.fail === true) {
        return {
          command: "fake-kinocut",
          argv: [],
          exitCode: 1,
          timedOut: false,
          stdout: "",
          stderr: "boom",
          stdoutBytes: 0,
          stderrBytes: 4,
          wallClockMs: 1,
          kinocutVersion: "1.16.1",
        };
      }
      if (options.writeOutput !== false) {
        // The output content depends on the materialized source bytes, so distinct
        // sources produce distinct derivatives (as a real decoder would); a
        // deterministic recipe stays byte-identical across runs, and webm mixes in
        // a per-call salt to reproduce the spike's nondeterminism.
        const input = readFileSync(invocation.inputPath);
        let salt = 1;
        for (const byte of input.subarray(0, 64)) salt = (salt * 31 + byte) & 0xffff;
        if (invocation.format === "webm") salt = (salt + call * 977) & 0xffff;
        writeFileSync(invocation.outputPath, headerBytes(invocation.format, salt));
      }
      return {
        command: "fake-kinocut",
        argv: ["convert", invocation.format],
        exitCode: 0,
        timedOut: false,
        stdout: "{}",
        stderr: "",
        stdoutBytes: 2,
        stderrBytes: 0,
        wallClockMs: 1,
        kinocutVersion: "1.16.1",
      };
    },
  };
}

function seedProject(id: string): void {
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(id, "0.1", "{}", 42);
}

function seedRevision(projectId: string, revisionId: string): void {
  connection.db
    .prepare(
      "INSERT INTO project_revisions " +
        "(revision_id, project_id, parent_revision_id, snapshot_json, created_at, audio_document_ref) " +
        "VALUES (?, ?, NULL, ?, ?, NULL)",
    )
    .run(revisionId, projectId, "{}", AT);
}

function ingestParent(projectId: string, name: string, license?: string): string {
  const path = join(sourceDir, name);
  // Distinct bytes per parent name, so two parents never collide on their content
  // address (a collision would make them the same admitted asset).
  let salt = 0;
  for (const ch of name) salt = (salt * 31 + ch.charCodeAt(0)) & 0xffff;
  writeFileSync(path, headerBytes("mp4", salt));
  return ingestAsset(
    connection,
    casRoot,
    {
      projectId,
      source: path,
      declaredKind: "video",
      declaredMimeType: "video/mp4",
      ...(license !== undefined ? { license } : {}),
    },
    { allowedSourceRoots: [sourceDir] },
  ).ref;
}

async function codeOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof DerivationError) return error.code;
    throw error;
  }
  throw new Error("expected DerivationError");
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp29-derive-"));
  casRoot = join(tempDir, "cas");
  sourceDir = join(tempDir, "sources");
  workspace = join(tempDir, "workspace");
  mkdirSync(sourceDir);
  mkdirSync(workspace);
  connection = openProjectStore(join(tempDir, "main.sqlite"));
  runMigrations(connection);
  seedProject(PROJECT_A);
  seedProject(PROJECT_B);
  seedRevision(PROJECT_A, REVISION_A);
  seedRevision(PROJECT_B, REVISION_B);
});

afterEach(() => {
  try {
    connection.close();
  } catch {
    // already closed
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("deriveAsset", () => {
  it("derives a video.format.mp4 from an admitted asset and records the AI-12 edge", async () => {
    const parentRef = ingestParent(PROJECT_A, "src.mp4", "own-work");
    const result = await deriveAsset(
      connection,
      casRoot,
      {
        projectId: PROJECT_A,
        assetRef: parentRef,
        recipeId: "video.format.mp4",
        workspace,
        revisionId: REVISION_A,
        createdAt: AT,
      },
      { runner: makeRunner(), allowedWorkspaceRoots: [workspace] },
    );

    expect(result.parentRef).toBe(parentRef);
    expect(result.kind).toBe("video");
    expect(result.mediaType).toBe("video/mp4");
    expect(result.record.derivedFrom).toBe(parentRef);
    expect(result.record.kinocutVersion).toBe("1.16.1");
    expect(result.record.recipeId).toBe("video.format.mp4");
    expect(result.record.deterministic).toBe(true);
    expect(result.record.nondeterministic).toBe(false);
    // The receipt records the ACTUAL executed materialized copy's hash.
    expect(result.record.materializedSourceHash).toBe(parentRef);
    expect(result.record.outputHash).toBe(result.derivedRef);

    // The provenance edge names the source hash: parent asset -> derivative asset.
    const edges = getEdgesFrom(connection, "asset", parentRef);
    expect(edges.some((edge) => edge.toNodeKind === "asset" && edge.toNodeId === result.derivedRef)).toBe(
      true,
    );
  });

  it("copies the parent license (and copies a missing license as missing)", async () => {
    const licensed = ingestParent(PROJECT_A, "licensed.mp4", "cc-by-4.0");
    const unlicensed = ingestParent(PROJECT_A, "unlicensed.mp4");

    const withLicense = await deriveAsset(
      connection,
      casRoot,
      {
        projectId: PROJECT_A,
        assetRef: licensed,
        recipeId: "audio.extract.wav",
        workspace,
        revisionId: REVISION_A,
        createdAt: AT,
      },
      { runner: makeRunner(), allowedWorkspaceRoots: [workspace] },
    );
    // The parent's declared license is copied by copy, never inferred.
    expect(withLicense.license).toBe("cc-by-4.0");

    const withoutLicense = await deriveAsset(
      connection,
      casRoot,
      {
        projectId: PROJECT_A,
        assetRef: unlicensed,
        recipeId: "video.format.mp4",
        workspace,
        revisionId: REVISION_A,
        createdAt: AT,
      },
      { runner: makeRunner(), allowedWorkspaceRoots: [workspace] },
    );
    // A parent with no license yields a derivative with no license.
    expect(withoutLicense.license).toBeNull();
  });

  it("is byte-deterministic for a deterministic recipe, and flags video.format.webm nondeterminism", async () => {
    const parentRef = ingestParent(PROJECT_A, "src2.mp4");
    const derive = (recipeId: string, runner: DerivationRunner) =>
      deriveAsset(
        connection,
        casRoot,
        { projectId: PROJECT_A, assetRef: parentRef, recipeId, workspace, revisionId: REVISION_A, createdAt: AT },
        { runner, allowedWorkspaceRoots: [workspace] },
      );

    const mp4a = await derive("video.format.mp4", makeRunner());
    const mp4b = await derive("video.format.mp4", makeRunner());
    expect(mp4b.derivedRef).toBe(mp4a.derivedRef);
    expect(mp4b.created).toBe(false);

    const webmA = await derive("video.format.webm", makeRunner());
    const webmB = await derive("video.format.webm", makeRunner());
    // The webm recipe is nondeterministic: the flag is recorded (and the bytes
    // need not be equal).
    expect(webmA.record.nondeterministic).toBe(true);
    expect(webmA.record.deterministic).toBe(false);
    expect(webmB.record.nondeterministic).toBe(true);
  });

  it("refuses an unknown recipe", async () => {
    const parentRef = ingestParent(PROJECT_A, "src3.mp4");
    expect(
      await codeOf(() =>
        deriveAsset(
          connection,
          casRoot,
          { projectId: PROJECT_A, assetRef: parentRef, recipeId: "video.alpha.mov", workspace, revisionId: REVISION_A },
          { runner: makeRunner(), allowedWorkspaceRoots: [workspace] },
        ),
      ),
    ).toBe("DERIVE_UNKNOWN_RECIPE");
  });

  it("refuses an input that is a URL or a path, not a CAS handle", async () => {
    expect(
      await codeOf(() =>
        deriveAsset(
          connection,
          casRoot,
          { projectId: PROJECT_A, assetRef: "https://example.com/x.mp4", recipeId: "video.format.mp4", workspace, revisionId: REVISION_A },
          { runner: makeRunner(), allowedWorkspaceRoots: [workspace] },
        ),
      ),
    ).toBe("DERIVE_INPUT_NOT_CAS_REF");
    expect(
      await codeOf(() =>
        deriveAsset(
          connection,
          casRoot,
          { projectId: PROJECT_A, assetRef: "C:/tmp/x.mp4", recipeId: "video.format.mp4", workspace, revisionId: REVISION_A },
          { runner: makeRunner(), allowedWorkspaceRoots: [workspace] },
        ),
      ),
    ).toBe("DERIVE_INPUT_NOT_CAS_REF");
  });

  it("refuses a missing parent and a cross-project parent", async () => {
    const absent = `sha256:${"e".repeat(64)}`;
    expect(
      await codeOf(() =>
        deriveAsset(
          connection,
          casRoot,
          { projectId: PROJECT_A, assetRef: absent, recipeId: "video.format.mp4", workspace, revisionId: REVISION_A },
          { runner: makeRunner(), allowedWorkspaceRoots: [workspace] },
        ),
      ),
    ).toBe("DERIVE_PARENT_NOT_ADMITTED");

    const foreignRef = ingestParent(PROJECT_B, "foreign.mp4");
    expect(
      await codeOf(() =>
        deriveAsset(
          connection,
          casRoot,
          { projectId: PROJECT_A, assetRef: foreignRef, recipeId: "video.format.mp4", workspace, revisionId: REVISION_A },
          { runner: makeRunner(), allowedWorkspaceRoots: [workspace] },
        ),
      ),
    ).toBe("DERIVE_PARENT_NOT_ADMITTED");
  });

  it("fails closed with no runner, on a runner failure, and on a missing output", async () => {
    const parentRef = ingestParent(PROJECT_A, "src4.mp4");
    const base = {
      projectId: PROJECT_A,
      assetRef: parentRef,
      recipeId: "video.format.mp4",
      workspace,
      revisionId: REVISION_A,
    } as const;

    expect(await codeOf(() => deriveAsset(connection, casRoot, base, {}))).toBe(
      "DERIVE_RUNNER_UNAVAILABLE",
    );
    expect(
      await codeOf(() =>
        deriveAsset(connection, casRoot, base, {
          runner: makeRunner({ fail: true }),
          allowedWorkspaceRoots: [workspace],
        }),
      ),
    ).toBe("DERIVE_RUNNER_FAILED");
    expect(
      await codeOf(() =>
        deriveAsset(connection, casRoot, base, {
          runner: makeRunner({ writeOutput: false }),
          allowedWorkspaceRoots: [workspace],
        }),
      ),
    ).toBe("DERIVE_OUTPUT_MISSING");
  });
});
