// FP34-tts-provider (phase B) — real MeloTTS inside the FP30 AppContainer
// (ACR-FACTORY-FP34-002 §6 item 2; node document §10 "real engine inside the gate").
//
// Gated by `ISOLATION_E2E=1 TTS_E2E=1` (the FP30/FP29 real-stack discipline: the
// default `pnpm test` regression never depends on the operator's MeloTTS install or
// on the Windows sandbox helper). When enabled it drives the REAL production path:
// `synthesizeNarration` -> `createIsolatedMeloRunner` -> `runIsolated` -> the pinned
// MeloTTS in the AppContainer -> the WAV admitted to CAS -> the FP31 zero-cost
// event. It also captures the launcher's stdout facts (cold-start / model-load /
// synthesis seconds) and proves the sandbox negatives: network denied, a write into
// a granted runtime root denied, a read outside every grant denied, the memory cap
// enforced, and `ISOLATION_REQUIRED` with no gate.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  IsolationError,
  createIsolationHost,
  createIsolationRegistry,
  sandboxHelperSourcePath,
} from "@motion/isolation";
import {
  materializeAsset,
  openProjectStore,
  readAsset,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createCostGovernanceApi } from "../../src/cost/index.js";
import { TtsError } from "../../src/tts/errors.js";
import {
  TTS_MEMORY_CEILING_BYTES,
  createIsolatedMeloRunner,
  defaultTtsRuntimeConfig,
  meloLauncherParamsToken,
  wallClockMsFor,
  type TtsEngineInvocation,
  type TtsRuntimeConfig,
} from "../../src/tts/index.js";
import { synthesizeNarration } from "../../src/tts/synthesize.js";

const ENABLED = process.env["ISOLATION_E2E"] === "1" && process.env["TTS_E2E"] === "1";
const CSC = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
const NATIVE_DIR = dirname(sandboxHelperSourcePath());

const PROJECT_ID = "proj-fp34-e2e";
const SESSION_ID = "session-fp34-e2e";
const AT = "2026-10-17T00:00:00.000Z";
const APP_CONTAINER = "motion.fp34.tts.e2e";

const TEXT_PLAIN = "大家好，欢迎来到本节课程。";
const TEXT_NUMBERS = "准确率达到 98%，温度是 -5.5 度，会议 12:30 开始。";

let tempDir: string;
let casRoot: string;
let workspace: string;
let stagingRoot: string;
let helperBuildDir: string;
let probePath: string;
let connection: ProjectStoreConnection;
let runtime: TtsRuntimeConfig;

function compileNative(): void {
  if (process.platform !== "win32") throw new Error("the sandbox helper is Windows-only");
  if (!existsSync(CSC)) throw new Error(`csc.exe not found at ${CSC}`);
  const isolationNative = join(NATIVE_DIR);
  for (const [src, out] of [
    ["SandboxHelper.cs", "SandboxHelper.exe"],
    ["ProbeProgram.cs", "ProbeProgram.exe"],
  ] as const) {
    const result = spawnSync(
      CSC,
      ["/nologo", "/target:exe", `/out:${join(helperBuildDir, out)}`, join(isolationNative, src)],
      { encoding: "utf8" },
    );
    if (result.status !== 0) throw new Error(`failed to compile ${src}: ${result.stderr}`);
  }
  probePath = join(helperBuildDir, "ProbeProgram.exe");
}

/** A minimal valid PNG (header + IHDR + IEND) so the FP28 ingest admits it. */
function tinyPng(): Uint8Array {
  const bytes = new Uint8Array(8 + 4 + 4 + 4 + 4 + 4 + 12);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, 16, false);
  view.setUint32(20, 16, false);
  bytes.set([0x49, 0x45, 0x4e, 0x44], 33);
  return bytes;
}

function wavHeader(path: string): { sampleRate: number; channels: number; dataBytes: number } {
  const bytes = readFileSync(path);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readAscii = (offset: number, length: number) =>
    Array.from(bytes.subarray(offset, offset + length))
      .map((byte) => String.fromCharCode(byte))
      .join("");
  if (readAscii(0, 4) !== "RIFF" || readAscii(8, 4) !== "WAVE") {
    throw new Error("not a RIFF/WAVE file");
  }
  return {
    channels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    dataBytes: view.getUint32(40, true),
  };
}

interface CapturedRun {
  readonly wallClockMs: number;
  readonly stdout: string;
  readonly outputWav: string | null;
  readonly peakProcessBytes: number | null;
  readonly peakJobBytes: number | null;
}

function peaksFromManifest(stdout: string): {
  peakProcessBytes: number | null;
  peakJobBytes: number | null;
} {
  const pick = (key: string): number | null => {
    const match = stdout.match(new RegExp(`^${key}=(\\d+)$`, "m"));
    return match === null ? null : Number(match[1]);
  };
  return { peakProcessBytes: pick("PEAK_PROCESS_MEMORY"), peakJobBytes: pick("PEAK_JOB_MEMORY") };
}

/**
 * FP30-FIX-02 §6 item 3: the child's stdio is NUL, so the launcher's own stdout
 * facts can no longer be captured through the helper. The sandboxed run is used for
 * the WAV and the helper's committed-memory peaks; a direct (unsandboxed) run of the
 * same pinned launcher captures the cold-start/model-load/synthesis timings.
 */
function runLauncherInSandbox(paramsToken: string, timeoutMs: number): CapturedRun {
  const root = mkdtempSync(join(stagingRoot, "fp34-run-"));
  const inputDir = join(root, "input");
  const outputDir = join(root, "output");
  mkdirSync(inputDir);
  mkdirSync(outputDir);
  const memMb = Math.ceil(TTS_MEMORY_CEILING_BYTES / (1024 * 1024));
  const args = [
    "run",
    APP_CONTAINER,
    String(memMb),
    "8",
    String(timeoutMs),
    inputDir,
    outputDir,
    ...runtime.runtimeRoots.flatMap((entry) => ["--root", entry]),
    runtime.python,
    runtime.launcherPath,
    "--params-b64",
    paramsToken,
    "--output-dir",
    outputDir,
  ];
  const started = Date.now();
  const result = spawnSync(runtime.sandboxHelperPath, args, {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  const wallClockMs = Date.now() - started;
  const stdout = result.stdout ?? "";
  const wavPath = join(outputDir, "narration.wav");
  const peaks = peaksFromManifest(stdout);
  return {
    wallClockMs,
    stdout,
    outputWav: existsSync(wavPath) ? wavPath : null,
    ...peaks,
  };
}

/** A direct (unsandboxed) run of the same launcher, purely to read its timing facts. */
function runLauncherDirect(paramsToken: string): {
  facts: Record<string, unknown> | null;
  wallClockMs: number;
} {
  const root = mkdtempSync(join(tmpdir(), "motion-fp34-direct-"));
  const outputDir = join(root, "output");
  mkdirSync(outputDir);
  const started = Date.now();
  const result = spawnSync(
    runtime.python,
    [runtime.launcherPath, "--params-b64", paramsToken, "--output-dir", outputDir],
    { encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
  );
  const stdout = result.stdout ?? "";
  const factsLine = stdout.split(/\r?\n/).find((line) => line.includes('"melo-tts-facts"'));
  rmSync(root, { recursive: true, force: true });
  return {
    facts: factsLine === undefined ? null : (JSON.parse(factsLine) as Record<string, unknown>),
    wallClockMs: Date.now() - started,
  };
}

function invocationFixture(text: string): TtsEngineInvocation {
  return {
    normalizedText: text,
    voiceId: "melo-zh-default",
    language: "zh",
    speed: 0.85,
    speakerId: "ZH",
    outputPath: join(workspace, "measure.wav"),
    timeoutMs: 300_000,
    maxOutputBytes: 64 * 1024 * 1024,
  };
}

beforeAll(() => {
  if (!ENABLED) return;
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp34-e2e-"));
  casRoot = join(tempDir, "cas");
  workspace = join(tempDir, "workspace");
  stagingRoot = join(tempDir, "staging");
  helperBuildDir = join(tempDir, "build");
  mkdirSync(workspace);
  mkdirSync(stagingRoot);
  mkdirSync(helperBuildDir);
  compileNative();
  connection = openProjectStore(join(tempDir, "main.sqlite"));
  runMigrations(connection);
  connection.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(PROJECT_ID, "0.1", "{}", 42);
  runtime = defaultTtsRuntimeConfig({
    sandboxHelperPath: join(helperBuildDir, "SandboxHelper.exe"),
    stagingRoot,
    appContainerName: APP_CONTAINER,
  });
});

afterAll(() => {
  try {
    connection?.close();
  } catch {
    // already closed
  }
  if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
});

describe.skipIf(!ENABLED)("FP34 real MeloTTS in the AppContainer", () => {
  it("synthesises narration through the FP30 gate and admits the WAV to CAS", async () => {
    const cost = createCostGovernanceApi({ connection, now: () => Date.parse(AT) });
    const runner = createIsolatedMeloRunner({
      connection,
      casRoot,
      projectId: PROJECT_ID,
      runtime,
    });
    const pins = { pinsFile: runtime.enginePinsFile, roots: runtime.enginePinRoots };

    const synthesize = (text: string) =>
      synthesizeNarration(
        connection,
        casRoot,
        { text, voiceId: "melo-zh-default", language: "zh" },
        {
          runner,
          pins,
          cost,
          context: { projectId: PROJECT_ID, sessionId: SESSION_ID },
          workspace,
          timeoutMs: 300_000,
          maxOutputBytes: 64 * 1024 * 1024,
          now: () => Date.parse(AT),
          createdAt: AT,
        },
      );

    for (const text of [TEXT_PLAIN, TEXT_NUMBERS]) {
      const result = await synthesize(text);
      expect(result.audioAssetRef).toMatch(/^sha256:[0-9a-f]{64}$/);
      // The asset hash equals the admitted bytes.
      expect(result.audioAssetHash).toBe(result.audioAssetRef);
      // Timing is honestly absent.
      expect(result.timingAssetRef).toBeNull();
      expect(result.timingNoneReason).toContain("no per-word timing");
      expect(result.provenance.timing.kind).toBe("none");
      // Provenance is complete.
      expect(result.provenance.engine.id).toBe("melo-tts");
      expect(result.provenance.engine.version).toBe(runtime.engineVersion);
      expect(result.provenance.models.length).toBeGreaterThanOrEqual(4);
      expect(result.provenance.license.id).toBe("MIT");
      expect(result.provenance.producerRunId).toHaveLength(32);
      // The engine made no outbound request by design; the run reached the CAS.
      const asset = readAsset(connection, PROJECT_ID, result.audioAssetRef);
      expect(asset?.kind).toBe("audio");
      expect(asset?.mediaType).toBe("audio/wav");
      expect(asset?.license).toBe("MIT");
      // The WAV is a real 44100 Hz mono clip of a plausible duration.
      const materialized = materializeAsset(connection, casRoot, {
        projectId: PROJECT_ID,
        assetRef: result.audioAssetRef,
        workspace,
        fileName: "assert.wav",
      });
      const header = wavHeader(materialized.path);
      expect(header.sampleRate).toBe(44100);
      expect(header.channels).toBe(1);
      const durationSecs = header.dataBytes / 2 / header.sampleRate;
      expect(durationSecs).toBeGreaterThan(0.5);
      expect(durationSecs).toBeLessThan(120);

      // The FP31 genuine zero-cost LOCAL_COMPUTE event exists.
      const event = connection.db
        .prepare(
          "SELECT unit, quantity, amount_micros, currency, provider FROM cost_event WHERE logical_paid_operation_id = ?",
        )
        .get(`local-tts:${result.canonicalRequestHash}`) as unknown as
        | {
            unit: string;
            quantity: number;
            amount_micros: number;
            currency: string;
            provider: string;
          }
        | undefined;
      expect(event?.unit).toBe("LOCAL_COMPUTE");
      expect(event?.amount_micros).toBe(0);
      expect(event?.provider).toBe("melo-tts");
    }
  }, 900_000);

  it("captures the launcher timing facts and the sandboxed committed-memory peaks", () => {
    const token = meloLauncherParamsToken(runtime, invocationFixture(TEXT_PLAIN));
    const direct = runLauncherDirect(token);
    expect(direct.facts).not.toBeNull();
    const facts = direct.facts as Record<string, unknown>;
    expect(facts["sampleRate"]).toBe(44100);
    expect(facts["engineVersion"]).toBe(runtime.engineVersion);
    expect(Number(facts["durationSecs"])).toBeGreaterThan(0.5);
    expect(Number(facts["coldStartSecs"])).toBeGreaterThan(0);
    expect(Number(facts["modelLoadSecs"])).toBeGreaterThan(0);
    expect(Number(facts["synthSecs"])).toBeGreaterThan(0);
    const rtf = Number(facts["synthSecs"]) / Number(facts["durationSecs"]);
    expect(rtf).toBeGreaterThan(0);

    const captured = runLauncherInSandbox(token, wallClockMsFor(runtime, TEXT_PLAIN));
    expect(captured.outputWav).not.toBeNull();
    expect(captured.peakProcessBytes).not.toBeNull();
    expect(captured.peakJobBytes).not.toBeNull();
    console.log(
      `[FP30-FIX-02-MEASURE] sandboxWall=${captured.wallClockMs}ms ` +
        `peakProcess=${captured.peakProcessBytes}B peakJob=${captured.peakJobBytes}B ` +
        `perProcessCap=${TTS_MEMORY_CEILING_BYTES}B ` +
        `directWall=${direct.wallClockMs}ms cold=${facts["coldStartSecs"]}s ` +
        `load=${facts["modelLoadSecs"]}s synth=${facts["synthSecs"]}s duration=${facts["durationSecs"]}s ` +
        `rtf=${rtf.toFixed(2)} bytes=${facts["sizeBytes"]}`,
    );
  }, 900_000);

  it("reports whether repeated identical runs are byte-deterministic (recorded honestly)", () => {
    const token = meloLauncherParamsToken(runtime, invocationFixture(TEXT_PLAIN));
    const first = runLauncherInSandbox(token, wallClockMsFor(runtime, TEXT_PLAIN));
    const second = runLauncherInSandbox(token, wallClockMsFor(runtime, TEXT_PLAIN));
    expect(first.outputWav).not.toBeNull();
    expect(second.outputWav).not.toBeNull();
    const a = readFileSync(first.outputWav as string);
    const b = readFileSync(second.outputWav as string);
    const identical = a.equals(b);
    console.log(
      `[FP34-DETERMINISM] identical=${identical} bytesA=${a.byteLength} bytesB=${b.byteLength}`,
    );
    expect(a.byteLength).toBeGreaterThan(0);
  }, 900_000);

  it("contains the network, a write into a runtime root and a read outside every grant", () => {
    const limits = {
      maxMemoryBytes: 512 * 1024 * 1024,
      maxProcessCount: 8,
      maxWallClockMs: 30_000,
      maxOutputBytes: 4 * 1024 * 1024,
      maxOutputFiles: 4,
    };
    // A dedicated granted runtime root (never the operator's real install).
    const grantedRoot = join(tempDir, "granted-root");
    mkdirSync(grantedRoot, { recursive: true });
    const roots = [...runtime.runtimeRoots, grantedRoot];
    const hostWith = (
      kind: string,
      argTemplate: readonly string[],
      outputKind: "data" | "image" = "data",
    ) =>
      createIsolationHost({
        registry: createIsolationRegistry([
          { kind, command: probePath, argTemplate, outputKinds: [outputKind] },
        ]),
        projectId: PROJECT_ID,
        connection,
        casRoot,
        sandboxHelperPath: runtime.sandboxHelperPath,
        appContainerName: APP_CONTAINER,
        stagingRoot,
        runtimeRoots: roots,
      });

    // Network denied -> the payload writes no escape marker.
    const net = hostWith("fp34.net", ["net", "{outputDir}"]);
    expect(net.runIsolated({ kind: "fp34.net", params: {} }, [], limits).outputs).toHaveLength(0);

    // A write into a granted runtime root is denied (RX only).
    const rootWrite = hostWith("fp34.rootwrite", ["rootwrite", "{outputDir}", grantedRoot]);
    const rootWriteResult = rootWrite.runIsolated(
      { kind: "fp34.rootwrite", params: {} },
      [],
      limits,
    );
    expect(rootWriteResult.outputs).toHaveLength(0);
    expect(existsSync(join(grantedRoot, "fp30-root-escape.txt"))).toBe(false);

    // A read inside a granted root succeeds; a read outside every grant is denied.
    const marker = join(grantedRoot, "marker.png");
    writeFileSync(marker, tinyPng());
    const rootRead = hostWith("fp34.rootread", ["readfile", "{outputDir}", marker], "image");
    expect(
      rootRead.runIsolated({ kind: "fp34.rootread", params: {} }, [], limits).outputs,
    ).toHaveLength(1);

    const secret = join(tempDir, "not-granted.png");
    writeFileSync(secret, tinyPng());
    const secretRead = hostWith("fp34.secretread", ["readfile", "{outputDir}", secret], "image");
    expect(
      secretRead.runIsolated({ kind: "fp34.secretread", params: {} }, [], limits).outputs,
    ).toHaveLength(0);
  }, 120_000);

  it("fails closed with SANDBOX_LIMIT when the memory cap is exceeded", () => {
    const host = createIsolationHost({
      registry: createIsolationRegistry([
        {
          kind: "fp34.alloc",
          command: probePath,
          argTemplate: ["alloc", "{outputDir}"],
          outputKinds: ["data"],
        },
      ]),
      projectId: PROJECT_ID,
      connection,
      casRoot,
      sandboxHelperPath: runtime.sandboxHelperPath,
      appContainerName: APP_CONTAINER,
      stagingRoot,
      runtimeRoots: runtime.runtimeRoots,
    });
    let code = "";
    try {
      host.runIsolated({ kind: "fp34.alloc", params: {} }, [], {
        maxMemoryBytes: 128 * 1024 * 1024,
        maxProcessCount: 8,
        maxWallClockMs: 30_000,
        maxOutputBytes: 4 * 1024 * 1024,
        maxOutputFiles: 4,
      });
    } catch (error) {
      code = error instanceof IsolationError ? error.code : "NOT-ISOLATION";
    }
    expect(code).toBe("SANDBOX_LIMIT");
  }, 120_000);

  it("fails closed with ISOLATION_REQUIRED when the sandbox helper is missing", async () => {
    const broken: TtsRuntimeConfig = {
      ...runtime,
      sandboxHelperPath: join(tempDir, "does-not-exist-helper.exe"),
    };
    const runner = createIsolatedMeloRunner({
      connection,
      casRoot,
      projectId: PROJECT_ID,
      runtime: broken,
    });
    let code = "";
    try {
      await runner.run(invocationFixture(TEXT_PLAIN));
    } catch (error) {
      if (error instanceof IsolationError) code = error.code;
      else if (error instanceof TtsError) code = error.code;
      else code = "OTHER";
    }
    expect(code).toBe("ISOLATION_REQUIRED");
  }, 60_000);
});
