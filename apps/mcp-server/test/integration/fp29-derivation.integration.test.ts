// FP29-derivatives-license-binding — real-stack derivation integration test
// (ACR-FACTORY-FP29-001 §6 item 1; node document §10 "real kinocut conversion").
//
// Gated by `KINOCUT_E2E=1` (the same gate the other real-kinocut suites use), so
// the default `pnpm test` regression does not depend on a kinocut installation.
// When enabled it drives the REAL path: a synthesized source video is admitted to
// CAS, `deriveAsset` materializes it by verified copy, converts it through the
// real kinocut `convert`/`extract-audio` operations, ingests the derivative back
// through FP28 and records the AI-12 edge. It proves byte-determinism for the
// deterministic recipes and the recorded nondeterminism flag for
// `video.format.webm`.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { deflateSync } from "node:zlib";

import { createIsolatedKinocutRunner, deriveAsset } from "@motion/core";
import { pythonDecoderLauncherPath, sandboxHelperSourcePath } from "@motion/isolation";
import {
  getEdgesFrom,
  ingestAsset,
  openProjectStore,
  readAsset,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const enabled = process.env.KINOCUT_E2E === "1";
const KINOCUT = process.env.KINOCUT_BIN?.trim() || "kino";

const PROJECT_ID = "proj-fp29-derive-integration";
const REVISION_ID = `sha256:${"1".repeat(64)}`;
const AT = "2026-05-05T00:00:00.000Z";
const APP_CONTAINER_NAME = "motion.fp29.derivation.isolated";
const CSC = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";

let tempDir: string;
let casRoot: string;
let workDir: string;
let connection: ProjectStoreConnection;

// FP30-FIX-01: the FP29 derivation half now runs inside the FP30 gate, so the
// real-kinocut test also needs the compiled sandbox helper, the venv Python, and
// the host-configured decoder runtime roots.
let helperBuildDir = "";
let helperPath = "";
let kinocutPython = "";
let runtimeRoots: readonly string[] = [];
let kinocutVersion: string | null = null;

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/** A minimal solid-color RGB PNG (zlib + CRC, no external bytes). */
function solidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 3);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const p = rowStart + 1 + x * 3;
      raw[p] = rgb[0];
      raw[p + 1] = rgb[1];
      raw[p + 2] = rgb[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function kino(args: readonly string[]): void {
  const result = spawnSync(KINOCUT, [...args], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`kino ${args.join(" ")} failed (${result.status}): ${result.stderr}`);
  }
}

function seedProject(): void {
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(PROJECT_ID, "0.1", "{}", 42);
  connection.db
    .prepare(
      "INSERT INTO project_revisions " +
        "(revision_id, project_id, parent_revision_id, snapshot_json, created_at, audio_document_ref) " +
        "VALUES (?, ?, NULL, ?, ?, NULL)",
    )
    .run(REVISION_ID, PROJECT_ID, "{}", AT);
}

/** The venv root of the pinned kinocut, its base interpreter, system FFmpeg, adapter dir. */
function resolveRuntimeRoots(): readonly string[] {
  const venvRoot = dirname(dirname(KINOCUT));
  kinocutPython = join(venvRoot, "Scripts", "python.exe");
  const cfg = readFileSync(join(venvRoot, "pyvenv.cfg"), "utf8");
  const homeLine = cfg.split(/\r?\n/).find((line) => line.trim().toLowerCase().startsWith("home"));
  const baseInterpreter = homeLine?.split("=").slice(1).join("=").trim() ?? "";
  const ffmpegDir = (process.env["PATH"] ?? "")
    .split(delimiter)
    .filter((entry) => entry.length > 0)
    .find((entry) => existsSync(join(entry, "ffprobe.exe")));
  const adapterDir = dirname(pythonDecoderLauncherPath());
  const roots = [venvRoot, baseInterpreter, ffmpegDir ?? "", adapterDir].filter(
    (entry) => entry.length > 0 && existsSync(entry),
  );
  if (roots.length < 4) {
    throw new Error(
      `could not resolve all decoder runtime roots (venv=${venvRoot}, base=${baseInterpreter}, ffmpeg=${ffmpegDir ?? "?"})`,
    );
  }
  return roots;
}

beforeAll(() => {
  if (!enabled) return;
  if (!existsSync(CSC)) throw new Error(`csc.exe not found at ${CSC}`);
  helperBuildDir = mkdtempSync(join(tmpdir(), "motion-fp29-helper-"));
  const compiled = spawnSync(
    CSC,
    ["/nologo", "/target:exe", `/out:${join(helperBuildDir, "SandboxHelper.exe")}`, sandboxHelperSourcePath()],
    { encoding: "utf8" },
  );
  if (compiled.status !== 0) throw new Error(`failed to compile SandboxHelper.cs: ${compiled.stderr}`);
  helperPath = join(helperBuildDir, "SandboxHelper.exe");
  runtimeRoots = resolveRuntimeRoots();
  const version = spawnSync(KINOCUT, ["--version"], { encoding: "utf8" });
  kinocutVersion = /(\d+\.\d+\.\d+)/.exec(`${version.stdout}${version.stderr}`)?.[1] ?? null;
});

afterAll(() => {
  if (helperBuildDir.length > 0) rmSync(helperBuildDir, { recursive: true, force: true });
});

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp29-derive-e2e-"));
  casRoot = join(tempDir, "cas");
  workDir = join(tempDir, "work");
  mkdirSync(workDir);
  connection = openProjectStore(join(tempDir, "main.sqlite"));
  runMigrations(connection);
  seedProject();
});

afterEach(() => {
  try {
    connection.close();
  } catch {
    // already closed
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe.skipIf(!enabled)("FP29 real-kinocut derivation", () => {
  it(
    "derives format/audio assets through the real kinocut transport, deterministically and with lineage",
    async () => {
      const framePng = join(workDir, "frame.png");
      writeFileSync(framePng, solidPng(64, 64, [200, 40, 40]));
      const framePng2 = join(workDir, "frame2.png");
      writeFileSync(framePng2, solidPng(64, 64, [40, 80, 200]));

      // Synthesize a source with audio, as the spike's RESULTS.md records.
      const videoOnly = join(workDir, "src.mp4");
      kino(["--format", "json", "create-from-images", framePng, framePng2, "-f", "10", "-o", videoOnly]);
      const tone = join(workDir, "tone.wav");
      kino(["--format", "json", "audio-synthesize", "-o", tone, "-d", "2"]);
      const source = join(workDir, "src_audio.mp4");
      kino(["--format", "json", "add-audio", videoOnly, tone, "-o", source]);

      const parentRef = ingestAsset(
        connection,
        casRoot,
        {
          projectId: PROJECT_ID,
          source,
          declaredKind: "video",
          declaredMimeType: "video/mp4",
          license: "own-work",
        },
        { allowedSourceRoots: [workDir] },
      ).ref;

      // FP30-FIX-01: derive through the FP30 isolation gate (Job Object +
      // AppContainer) with the pinned kinocut as the sole decoder (I-13). The
      // decoder runtime roots are host-configured and never caller-supplied.
      const runner = createIsolatedKinocutRunner({
        connection,
        casRoot,
        projectId: PROJECT_ID,
        sandboxHelperPath: helperPath,
        appContainerName: APP_CONTAINER_NAME,
        stagingRoot: workDir,
        runtimeRoots,
        kinocutPython,
        runtimeAdapterPath: pythonDecoderLauncherPath(),
        kinocutVersion,
        limits: { maxWallClockMs: 120_000 },
      });
      const derive = (recipeId: string) =>
        deriveAsset(
          connection,
          casRoot,
          {
            projectId: PROJECT_ID,
            assetRef: parentRef,
            recipeId,
            workspace: workDir,
            revisionId: REVISION_ID,
            createdAt: AT,
          },
          { runner, allowedWorkspaceRoots: [workDir], timeoutMs: 120_000 },
        );

      // video.format.mp4 — deterministic; provenance edge names the source hash.
      const mp4a = await derive("video.format.mp4");
      expect(mp4a.mediaType).toBe("video/mp4");
      expect(mp4a.license).toBe("own-work");
      expect(mp4a.record.derivedFrom).toBe(parentRef);
      expect(mp4a.record.materializedSourceHash).toBe(parentRef);
      expect(mp4a.record.kinocutVersion).not.toBeNull();
      const edges = getEdgesFrom(connection, "asset", parentRef);
      expect(
        edges.some((edge) => edge.toNodeKind === "asset" && edge.toNodeId === mp4a.derivedRef),
      ).toBe(true);

      // The derivation record (including the materialized-copy hash actually
      // handed to the decoder) is persisted on the derivative asset itself.
      const storedDerivative = readAsset(connection, PROJECT_ID, mp4a.derivedRef);
      expect(storedDerivative?.mediaType).toBe("video/mp4");
      expect(storedDerivative?.license).toBe("own-work");
      const derivationMeta = storedDerivative?.meta?.["derivation"] as
        | { readonly materializedSourceHash?: string; readonly derivedFrom?: string }
        | undefined;
      expect(derivationMeta?.derivedFrom).toBe(parentRef);
      expect(derivationMeta?.materializedSourceHash).toBe(parentRef);

      const mp4b = await derive("video.format.mp4");
      expect(mp4b.derivedRef).toBe(mp4a.derivedRef);
      expect(mp4b.record.deterministic).toBe(true);

      // audio.extract.wav — deterministic.
      const wavA = await derive("audio.extract.wav");
      expect(wavA.mediaType).toBe("audio/wav");
      const wavB = await derive("audio.extract.wav");
      expect(wavB.derivedRef).toBe(wavA.derivedRef);

      // video.format.webm — reachable, NONDETERMINISTIC (flag recorded).
      const webmA = await derive("video.format.webm");
      expect(webmA.record.nondeterministic).toBe(true);
      expect(webmA.record.deterministic).toBe(false);
      const webmB = await derive("video.format.webm");
      expect(webmB.record.nondeterministic).toBe(true);

      // The derivative is a real admitted asset of the project (read back from CAS).
      const readBack = await derive("video.format.mp4");
      expect(readBack.derivedRef).toBe(mp4a.derivedRef);
    },
    180_000,
  );
});
