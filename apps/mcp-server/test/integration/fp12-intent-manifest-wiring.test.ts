// FP12-measurement-producers — app-level wiring test (no browser, no kinocut).
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP12-001.md §6
// item 2 and node doc FP12-measurement-producers.md §6/§9 ("apps/mcp-server 接线").
//
// `createArtifactMeasurement` binds the measurement producer and the per-Shot-
// revision intent-manifest store into one seam and exposes the operator intent
// flow. This test drives that seam through an in-memory kinocut transport (a
// wiring test, NOT production proof — the real Chrome+Remotion+kinocut proof is
// the package integration suite), and proves:
//   * the operator flow validates and persists a manifest for the exact revision;
//   * evaluation reads exactly that revision's manifest and reports the accepted
//     check `intentional`;
//   * a DIFFERENT revision inherits nothing (no cross-revision leakage);
//   * the operator flow refuses an invalid manifest fail-closed.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { KinocutRawResult, KinocutTransport } from "@motion/export-ffmpeg";
import { openProjectStore, runMigrations, type ProjectStoreConnection } from "@motion/project-store";
import type { DeliveryExpectedSpec } from "@motion/verifier";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { IntentManifestStoreError, createArtifactMeasurement } from "../../src/measurement/index.js";

// ---------------------------------------------------------------------------
// A deterministic in-memory kinocut transport (wiring only).
// ---------------------------------------------------------------------------

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i] as number;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function writeSolidPng(path: string, width: number, height: number, value: number): void {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolor RGB
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const p = rowStart + 1 + x * 3;
      raw[p] = value;
      raw[p + 1] = value;
      raw[p + 2] = value;
    }
  }
  writeFileSync(
    path,
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk("IHDR", ihdr),
      pngChunk("IDAT", deflateSync(raw)),
      pngChunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

function rawResult(stdout: string): KinocutRawResult {
  return {
    command: "stub-kinocut",
    argv: [],
    kinocutVersion: "1.16.1",
    capabilities: { exactProbe: true },
    exitCode: 0,
    stdout,
    stderr: "",
    timedOut: false,
    stdoutBytes: stdout.length,
    stderrBytes: 0,
    wallClockMs: 0,
  };
}

const PROBE_ENVELOPE = JSON.stringify({
  success: true,
  data: {
    width: 320,
    height: 240,
    duration: 0.32,
    fps: 25,
    codec: "h264",
    frame_count: 8,
    frame_count_source: "decoded",
    r_frame_rate: "25/1",
    format: "mp4",
  },
});

function stubTransport(): KinocutTransport {
  return {
    describe: () => ({ kind: "in-memory", command: "stub-kinocut" }),
    invoke: async () => rawResult("{}"),
    probe: async () => rawResult(PROBE_ENVELOPE),
    extractFrame: async (invocation) => {
      writeSolidPng(invocation.outputPath, 8, 8, 128);
      return rawResult(JSON.stringify({ success: true }));
    },
    mixAudio: async () => {
      throw new Error("mix-audio is not exercised by this wiring test");
    },
    audioQuality: async () => {
      throw new Error("video-quality-check is not exercised by this wiring test");
    },
    audioWaveform: async () => {
      throw new Error("audio-waveform is not exercised by this wiring test");
    },
  };
}

// ---------------------------------------------------------------------------

const EXPECTED_SPEC: DeliveryExpectedSpec = {
  width: 320,
  height: 240,
  frameRate: { numerator: 25, denominator: 1 },
  frameCount: 8,
  video: { codec: "h264" },
  audio: { required: false },
  durationSeconds: 0.32,
};

let root = "";
let connection: ProjectStoreConnection;

function seedRevision(store: ProjectStoreConnection, projectId: string, revisionId: string): void {
  store.db
    .prepare(
      "INSERT OR IGNORE INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(projectId, "0.1", "{}", 1);
  store.db
    .prepare(
      "INSERT INTO project_revisions (revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
        "VALUES (?, ?, ?, ?, ?)",
    )
    .run(revisionId, projectId, null, "{}", "2026-01-01T00:00:00.000Z");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fp12-wiring-"));
  connection = openProjectStore(join(root, "store.sqlite"));
  runMigrations(connection);
  seedRevision(connection, "p1", "sha256:rev-1");
  seedRevision(connection, "p1", "sha256:rev-2");
});

afterEach(() => {
  connection.close();
  rmSync(root, { recursive: true, force: true });
});

describe("FP12 app wiring — intent manifest per Shot revision", () => {
  it("reads the exact revision's manifest and reports the accepted check intentional; another revision inherits nothing", async () => {
    const artifactPath = join(root, "artifact.mp4");
    mkdirSync(root, { recursive: true });
    writeFileSync(artifactPath, "stub-artifact-bytes");

    const seam = createArtifactMeasurement({
      connection,
      allowedRoots: [root],
      transport: stubTransport(),
    });

    seam.writeIntentManifest({
      projectId: "p1",
      shotId: "shot-1",
      revisionId: "sha256:rev-1",
      manifest: {
        holds: [],
        transitions: [],
        handoffs: [],
        stylistic: [],
        acceptedChecks: [{ checkId: "D12", reviewer: "director", reason: "lawful black hold" }],
      },
      reviewer: "director",
      reason: "lawful black hold",
    });

    const rev1 = await seam.evaluateShotArtifact({
      projectId: "p1",
      shotId: "shot-1",
      revisionId: "sha256:rev-1",
      artifactPath,
      expectedSpec: EXPECTED_SPEC,
      frameRate: { numerator: 25, denominator: 1 },
      workDirectory: join(root, "work-1"),
    });
    const intentional = rev1.gating?.decisions.find((decision) => decision.checkId === "D12");
    expect(intentional?.effectiveGate).toBe("intentional");
    expect(intentional?.matchedIntents.join(" ")).toContain("reviewer=director");

    // A different revision has no stored manifest: nothing is inherited.
    const rev2 = await seam.evaluateShotArtifact({
      projectId: "p1",
      shotId: "shot-1",
      revisionId: "sha256:rev-2",
      artifactPath,
      expectedSpec: EXPECTED_SPEC,
      frameRate: { numerator: 25, denominator: 1 },
      workDirectory: join(root, "work-2"),
    });
    const rev2Decision = rev2.gating?.decisions.find((decision) => decision.checkId === "D12");
    expect(seam.readIntentManifest("p1", "shot-1", "sha256:rev-2")).toBeNull();
    expect(rev2Decision?.effectiveGate).not.toBe("intentional");
    expect(rev2Decision?.intentional).toBe(false);
  }, 120_000);

  it("refuses to store an invalid manifest fail-closed", () => {
    const seam = createArtifactMeasurement({
      connection,
      allowedRoots: [root],
      transport: stubTransport(),
    });

    expect(() =>
      seam.writeIntentManifest({
        projectId: "p1",
        shotId: "shot-1",
        revisionId: "sha256:rev-1",
        // acceptedChecks naming a fail-closed check (M11) is rejected whole.
        manifest: {
          holds: [],
          transitions: [],
          handoffs: [],
          stylistic: [],
          acceptedChecks: [{ checkId: "M11", reviewer: "director", reason: "no" }],
        },
        reviewer: "director",
        reason: "no",
      }),
    ).toThrow(IntentManifestStoreError);

    // Nothing was persisted.
    expect(seam.readIntentManifest("p1", "shot-1", "sha256:rev-1")).toBeNull();
  });
});
