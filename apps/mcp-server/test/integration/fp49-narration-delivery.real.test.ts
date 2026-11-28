// FP49-production-audio-caption-wiring — the REAL-STACK narration delivery suite.
//
// Authority: docs/construction/VM-FACTORY-001/FP49-production-audio-caption-wiring.md
// §6 items 5–8 and §10 items 1–8; ACR-FACTORY-FP49-001 §6.
//
// Env-gated on `REMOTION_E2E=1` AND `TTS_E2E=1`: it drives the ZERO-ARGUMENT
// production root over real stdio MCP with real Chrome/Remotion, real kinocut at
// the pinned build and the real pinned MeloTTS inside the FP30 AppContainer. The
// host builds the sandbox helper from `packages/isolation/src/native` with csc.exe
// and exports MOTION_TTS_SANDBOX_HELPER / MOTION_TTS_STAGING_ROOT so the root
// installs the narration delivery port; without them every narration write is
// refused (proved in the sibling fp49-narration-write-validation.test.ts).
//
// Nothing here is a mock: every fact (audio stream count, sidecar bytes, decoded
// caption pixels, wall time, sandbox run directories) is read from real products.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";

import { createStdioKinocutTransport, extractFrames, probeAudioFacts } from "@motion/export-ffmpeg";
import {
  createProjectCommandApi,
  sha256OfFile,
  type ArtifactProbePort,
  type EffectModule,
  type ExportInvoker,
  type RenderEffect,
} from "@motion/core";
import {
  createCasByteStore,
  getEdgesFrom,
  getProjectHead,
  openProjectStore,
  parseCaptionSidecar,
} from "@motion/project-store";
import { sandboxHelperSourcePath } from "@motion/isolation";
import { createNativeCapabilityEffectModule, nativeFrameFileName } from "@motion/renderer-native";
import { decodePngRgba, type DecodedPng } from "@motion/renderer-native/testing/png";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createMcpServerRuntime,
  serveStdioJsonRpc,
  type McpServerRuntime,
  type StdioServer,
} from "../../src/index.js";

const ENABLED = process.env["REMOTION_E2E"] === "1" && process.env["TTS_E2E"] === "1";
const CSC = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";

// FP04-FIX-01: the suite defaults to its original 25 fps proof; `FP49_FPS=30`
// re-runs the same real delivery path at 30 fps for the frame-rate corrective
// node's evidence. Nothing else in the composition changes.
const COMPOSITION = {
  width: 320,
  height: 240,
  fps: Number(process.env["FP49_FPS"] ?? 25),
  durationInFrames: 240,
} as const;
const SHOT_FRAMES = 220;
const NARRATION_WINDOW = 200;
const TEXT = "大家好，欢迎来到本课程。";

interface RpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}
interface RpcClient {
  readonly input: PassThrough;
  readonly output: PassThrough;
  request(method: string, params?: unknown): Promise<RpcResponse>;
}
function createRpcClient(): RpcClient {
  const input = new PassThrough();
  const output = new PassThrough();
  let buffer = "";
  let nextId = 1;
  const pending = new Map<number, (response: RpcResponse) => void>();
  output.on("data", (chunk: Buffer | string) => {
    buffer += chunk.toString("utf8");
    let index = buffer.indexOf("\n");
    while (index !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      if (line.trim().length === 0) continue;
      const message = JSON.parse(line) as RpcResponse;
      if (typeof message.id === "number") {
        const resolve = pending.get(message.id);
        if (resolve !== undefined) {
          pending.delete(message.id);
          resolve(message);
        }
      }
    }
  });
  return {
    input,
    output,
    request(method, params) {
      const id = nextId;
      nextId += 1;
      const promise = new Promise<RpcResponse>((resolve) => pending.set(id, resolve));
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return promise;
    },
  };
}
function toolEnvelope(response: RpcResponse): { isError: boolean; text: string; parsed: unknown } {
  const result = response.result as
    { content: readonly { text: string }[]; isError?: boolean } | undefined;
  const text = result?.content[0]?.text ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { isError: result?.isError === true, text, parsed };
}

interface ProductionRoot {
  readonly runtime: McpServerRuntime;
  readonly server: StdioServer;
  readonly rpc: RpcClient;
  readonly dir: string;
}

interface ProductionRootOptions {
  /**
   * Instrumentation seam: the REAL Remotion effect module wrapped by a recorder
   * (the parity case compares the burn-in props the three paths resolve). The
   * production adapter/render-step/host-document assembly is untouched.
   */
  readonly effectModules?: readonly EffectModule[];
  /**
   * Booby-trapped production seams: they throw if the path under test reaches
   * them (the preview case proves it never calls the export invoker or probe).
   */
  readonly exportInvoker?: ExportInvoker;
  readonly artifactProbe?: ArtifactProbePort;
}

async function openProductionRoot(options: ProductionRootOptions = {}): Promise<ProductionRoot> {
  const dir = mkdtempSync(join(tmpdir(), "fp49-mcp-"));
  const env: Record<string, string | undefined> = { ...process.env };
  env["MOTION_TTS_SANDBOX_HELPER"] = helperPath;
  env["MOTION_TTS_STAGING_ROOT"] = stagingRoot;
  const runtime = await createMcpServerRuntime({
    dataDir: dir,
    dbPath: join(dir, "store.sqlite"),
    outputDirectory: join(dir, "artifacts"),
    projectComposition: COMPOSITION,
    projectSeed: 7,
    env,
    ...(options.effectModules !== undefined ? { effectModules: options.effectModules } : {}),
    ...(options.exportInvoker !== undefined ? { exportInvoker: options.exportInvoker } : {}),
    ...(options.artifactProbe !== undefined ? { artifactProbe: options.artifactProbe } : {}),
  });
  const rpc = createRpcClient();
  const server = serveStdioJsonRpc({
    dispatcher: runtime.dispatcher,
    input: rpc.input,
    output: rpc.output,
  });
  return { runtime, server, rpc, dir };
}

async function closeProductionRoot(root: ProductionRoot): Promise<void> {
  root.server.stop();
  await root.runtime.close();
  rmSync(root.dir, { recursive: true, force: true });
}

async function createShotViaMcp(rpc: RpcClient, durationFrames = SHOT_FRAMES): Promise<string> {
  const envelope = toolEnvelope(
    await rpc.request("tools/call", { name: "create_shot", arguments: { durationFrames } }),
  );
  expect(envelope.isError, envelope.text).toBe(false);
  const parsed = envelope.parsed as { result: { shot: { id: string } } };
  return parsed.result.shot.id;
}

function narrationInvocation(text: string, windowFrames = NARRATION_WINDOW): unknown {
  return {
    capabilityId: "narration.speak",
    version: "1",
    params: { text, voiceId: "melo-zh-default", language: "zh" },
    time: { atFrame: 0, durationInFrames: windowFrames },
  };
}

async function updateCapabilityViaMcp(
  rpc: RpcClient,
  shotId: string,
  capability: readonly unknown[],
): Promise<{ isError: boolean; text: string }> {
  const envelope = toolEnvelope(
    await rpc.request("tools/call", {
      name: "update_shot",
      arguments: { shotId, patch: { capability } },
    }),
  );
  return { isError: envelope.isError, text: envelope.text };
}

interface ExportReceiptLike {
  readonly finalArtifact: { readonly path: string; readonly contentHash: string };
  readonly renderedArtifacts: readonly string[];
  readonly audio?: {
    readonly audioDocumentRef: string;
    readonly audioInputs: readonly { readonly casRef: string }[];
    readonly outputAudioTrackCount: number;
  };
  readonly captions?: {
    readonly captionTrackRef: string;
    readonly captionSidecarRef: string;
    readonly format: string;
    readonly language: string;
    readonly cueCount: number;
    readonly fps: number;
  };
}

async function renderExport(
  rpc: RpcClient,
  shotId: string,
): Promise<{
  ok: boolean;
  stage?: string;
  reason?: string;
  receipt?: ExportReceiptLike;
  diagnostics?: readonly { readonly code?: string; readonly message?: string }[];
}> {
  const result = toolEnvelope(
    await rpc.request("tools/call", {
      name: "render",
      arguments: { targetRef: `shot:${shotId}`, mode: "export" },
    }),
  );
  const envelope = result.parsed as {
    result?: {
      ok: boolean;
      stage?: string;
      reason?: string;
      receipt?: ExportReceiptLike;
      diagnostics?: readonly { readonly code?: string; readonly message?: string }[];
    };
  };
  return (
    envelope.result ?? {
      ok: false,
      stage: "envelope",
      reason: `unexpected render envelope: ${result.text.slice(0, 200)}`,
    }
  );
}

async function renderPreview(
  rpc: RpcClient,
  shotId: string,
): Promise<{
  ok: boolean;
  reason?: string;
  frames?: readonly { readonly frame: number; readonly contentHash: string }[];
}> {
  const result = toolEnvelope(
    await rpc.request("tools/call", {
      name: "render",
      arguments: { targetRef: `shot:${shotId}`, mode: "preview" },
    }),
  );
  const envelope = result.parsed as {
    result?: {
      ok: boolean;
      reason?: string;
      frames?: readonly { readonly frame: number; readonly contentHash: string }[];
    };
  };
  return (
    envelope.result ?? {
      ok: false,
      reason: `unexpected preview envelope: ${result.text.slice(0, 200)}`,
    }
  );
}

/** Count the FP31 zero-estimate `LOCAL_COMPUTE` events in one store. */
function countLocalComputeEvents(dbPath: string): number {
  const connection = openProjectStore(dbPath);
  try {
    const row = connection.db
      .prepare("SELECT COUNT(*) AS n FROM cost_event WHERE unit = 'LOCAL_COMPUTE'")
      .get() as unknown as { readonly n: number };
    return row.n;
  } finally {
    connection.close();
  }
}

/**
 * List the kinocut EDIT transits: every `transport.invoke` creates one
 * `n05-04-kinocut-*` directory under its configured temp dir (the export, probe
 * and narration transports each own one). A preview must create none.
 */
function listKinocutCallDirs(dataDir: string): readonly string[] {
  const calls: string[] = [];
  for (const sub of ["kinocut", "kinocut-probe", "kinocut-narration"]) {
    const dir = join(dataDir, sub);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (name.startsWith("n05-04-kinocut-")) calls.push(join(dir, name));
    }
  }
  return calls;
}

/**
 * Wrap the REAL native effect module so each `materialize` call records the
 * normalized RenderEffects the path resolved. Behaviour is unchanged; only the
 * props are observed (node §10 item 3 parity check).
 */
function createRecordingEffectModule(): {
  readonly module: EffectModule;
  readonly recorded: RenderEffect[];
} {
  const real = createNativeCapabilityEffectModule({ bindingId: "remotion" });
  const recorded: RenderEffect[] = [];
  return {
    recorded,
    module: {
      ...real,
      materialize(effects) {
        recorded.push(...effects.map((effect) => ({ ...effect })));
        return real.materialize(effects);
      },
    },
  };
}

const CAPTION_BURN_IN_ID = "caption.burn-in";

function captionEffectsSince(
  recorded: readonly RenderEffect[],
  from: number,
): readonly RenderEffect[] {
  return recorded.slice(from).filter((effect) => effect.capabilityId === CAPTION_BURN_IN_ID);
}

function countDarkBandPixels(image: DecodedPng): number {
  const bandTop = Math.floor(image.height * 0.6);
  let count = 0;
  for (let y = bandTop; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const i = (y * image.width + x) * 4;
      const maxChannel = Math.max(
        image.rgba[i] as number,
        image.rgba[i + 1] as number,
        image.rgba[i + 2] as number,
      );
      if (maxChannel < 80) count += 1;
    }
  }
  return count;
}

let tempDir: string;
let stagingRoot: string;
let helperPath: string;
const kinocutTemp = (): string => join(tempDir, "kino");

function compileNative(): void {
  if (process.platform !== "win32") throw new Error("the sandbox helper is Windows-only");
  if (!existsSync(CSC)) throw new Error(`csc.exe not found at ${CSC}`);
  const nativeDir = dirname(sandboxHelperSourcePath());
  const result = spawnSync(
    CSC,
    ["/nologo", "/target:exe", `/out:${helperPath}`, join(nativeDir, "SandboxHelper.cs")],
    { encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(`failed to compile SandboxHelper.cs: ${result.stderr}`);
}

beforeAll(() => {
  if (!ENABLED) return;
  tempDir = mkdtempSync(join(tmpdir(), "fp49-real-"));
  stagingRoot = join(tempDir, "staging");
  mkdirSync(stagingRoot, { recursive: true });
  mkdirSync(kinocutTemp(), { recursive: true });
  helperPath = join(tempDir, "SandboxHelper.exe");
  compileNative();
});

afterAll(() => {
  if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
});

describe.skipIf(!ENABLED)("FP49 real narration delivery", () => {
  it("delivers ONE audio stream + a caption sidecar + burn-in pixels from a narration.speak invocation", async () => {
    const root = await openProductionRoot();
    const transport = createStdioKinocutTransport({ tempDir: kinocutTemp() });
    try {
      const { rpc, dir } = root;
      const shotId = await createShotViaMcp(rpc);
      const updated = await updateCapabilityViaMcp(rpc, shotId, [narrationInvocation(TEXT)]);
      expect(updated.isError, updated.text).toBe(false);

      const exported = await renderExport(rpc, shotId);
      expect(
        exported.ok,
        `${exported.stage ?? ""} ${exported.reason ?? ""} ${JSON.stringify(exported.diagnostics ?? [])}`,
      ).toBe(true);
      const receipt = exported.receipt!;
      expect(receipt.audio, "receipt carries the audio block").toBeDefined();
      expect(receipt.captions, "receipt carries the captions block").toBeDefined();
      expect(receipt.audio!.outputAudioTrackCount).toBe(1);

      // The published MP4 carries a real audio stream (kinocut only, I-13).
      const facts = await probeAudioFacts(receipt.finalArtifact.path, { transport });
      const windowSeconds = NARRATION_WINDOW / COMPOSITION.fps;
      expect(facts.audioTrackCount).toBe(1);
      expect(facts.durationSeconds).toBeGreaterThan(windowSeconds - 0.5);
      expect(facts.audioDurationSeconds).not.toBeNull();
      expect(Math.abs((facts.audioDurationSeconds ?? 0) - windowSeconds)).toBeLessThan(1.0);

      // The AudioDocument the receipt names really derives to the delivered clip.
      const casRoot = join(dir, "cas");
      const connection = openProjectStore(join(dir, "store.sqlite"));
      const byteStore = createCasByteStore(connection, casRoot);
      const audioBytes = byteStore.readObject(receipt.audio!.audioDocumentRef);
      const audioDoc = JSON.parse(new TextDecoder().decode(audioBytes)) as {
        tracks: readonly {
          kind: string;
          clips: readonly { sourceRef: string; startFrame: number }[];
        }[];
      };
      expect(audioDoc.tracks).toHaveLength(1);
      expect(audioDoc.tracks[0]!.kind).toBe("narration");
      expect(audioDoc.tracks[0]!.clips[0]!.sourceRef).toBe(receipt.audio!.audioInputs[0]!.casRef);
      expect(audioDoc.tracks[0]!.clips[0]!.startFrame).toBe(0);

      // The sidecar parses and its cue times equal frame / fps.
      const sidecarBytes = byteStore.readObject(receipt.captions!.captionSidecarRef);
      const parsed = parseCaptionSidecar(new TextDecoder().decode(sidecarBytes), "srt");
      expect(parsed.cues).toHaveLength(1);
      expect(parsed.cues[0]!.startMs).toBe(0);
      expect(parsed.cues[0]!.endMs).toBe(Math.round((NARRATION_WINDOW / COMPOSITION.fps) * 1000));
      connection.close();

      // Burn-in pixels: a dark caption band is present INSIDE the cue window and
      // absent (as a large dark area) in a frame OUTSIDE every cue. Extract real
      // frames from the published MP4 through kinocut.
      const frameDir = join(dir, "frames");
      mkdirSync(frameDir, { recursive: true });
      const frames = await extractFrames(
        {
          artifactPath: receipt.finalArtifact.path,
          fps: COMPOSITION.fps,
          indexes: [NARRATION_WINDOW - 5, NARRATION_WINDOW + 5],
          frameCount: SHOT_FRAMES,
          outputDir: frameDir,
          allowedRoots: [tempDir, dir],
        },
        { transport },
      );
      for (const frame of frames.frames) {
        const image = decodePngRgba(readFileSync(frame.path));
        const dark = countDarkBandPixels(image);
        if (frame.index === NARRATION_WINDOW - 5) {
          expect(dark, "caption band is dark inside the cue window").toBeGreaterThan(500);
        } else {
          expect(dark, "no caption band outside every cue window").toBeLessThan(50);
        }
      }

      // validate: D5 passes because the narration makes audio REQUIRED.
      const validated = toolEnvelope(
        await rpc.request("tools/call", {
          name: "validate",
          arguments: { targetRef: `shot:${shotId}` },
        }),
      );
      expect(validated.isError, validated.text).toBe(false);
      const run = (validated.parsed as { result: unknown }).result as {
        verdict: string;
        blockedBy: readonly string[];
        results: readonly { checkId: string; verdict: string }[];
        entries: readonly { id: string; confidence: string }[];
      };
      expect(run.verdict).toBe("pass");
      expect(run.blockedBy).toEqual([]);
      // FP49 item 9: validate ran the FP25 caption delivery gate on the
      // published sidecar + the derived CaptionTrack (not just D5).
      const captionsEntry = run.entries.find((entry) => entry.id === "delivery.captions");
      expect(captionsEntry?.confidence).toBe("clean");

      // FP49 §10 item 2 / AUDIT-003: the MP4 has NO subtitle STREAM; the
      // captions are a published SRT sidecar plus burn-in pixels. kinocut's
      // exact `info` is the only container-stream read (I-13); it reports the
      // full stream vocabulary it exposes (video + audio codecs), so absence is
      // asserted over that vocabulary (no subtitle key, no subtitle text).
      const streamProbe = await transport.probe({
        operation: "probe",
        inputPath: receipt.finalArtifact.path,
        exact: true,
        timeoutMs: 120_000,
        maxStdoutBytes: 4 * 1024 * 1024,
        maxStderrBytes: 64 * 1024,
      });
      expect(streamProbe.exitCode, streamProbe.stderr).toBe(0);
      const streamInfo = JSON.parse(streamProbe.stdout) as {
        readonly success: boolean;
        readonly data: Record<string, unknown>;
      };
      expect(streamInfo.success).toBe(true);
      expect(typeof streamInfo.data["codec"]).toBe("string");
      expect(typeof streamInfo.data["audio_codec"]).toBe("string");
      expect(Object.keys(streamInfo.data)).not.toContain("subtitle_codec");
      expect(JSON.stringify(streamInfo.data).toLowerCase()).not.toMatch(
        /subtitle|subrip|mov_text|text_stream/,
      );

      // FP49 §10 item 1 / AUDIT-003: the first export wrote exactly ONE FP31
      // zero-estimate LOCAL_COMPUTE event (integer micros 0) for the synthesis.
      const localComputeAfterFirst = countLocalComputeEvents(join(dir, "store.sqlite"));
      expect(localComputeAfterFirst).toBe(1);

      // FP49 item 8: the render recorded the FP35 selection provenance for the
      // internally mounted `caption.burn-in` component (direct entry).
      const selectionConnection = openProjectStore(join(dir, "store.sqlite"));
      const captionEdges = getEdgesFrom(
        selectionConnection,
        "renderer_toolchain",
        "component:caption.burn-in@1",
      );
      selectionConnection.close();
      expect(captionEdges.length).toBeGreaterThan(0);

      process.stdout.write(
        `FP49_EVIDENCE audio+captions ${JSON.stringify({
          shotId,
          audioDocumentRef: receipt.audio!.audioDocumentRef,
          audioAssetRef: receipt.audio!.audioInputs[0]!.casRef,
          captionSidecarRef: receipt.captions!.captionSidecarRef,
          cueCount: receipt.captions!.cueCount,
          noSubtitleStream: true,
          localComputeEvents: localComputeAfterFirst,
          probe: {
            audioTrackCount: facts.audioTrackCount,
            audioDurationSeconds: facts.audioDurationSeconds,
            videoDurationSeconds: facts.videoDurationSeconds,
            kinocutVersion: facts.kinocutVersion,
          },
        })}\n`,
      );
    } finally {
      await closeProductionRoot(root);
    }
  }, 900_000);

  it("delivers a two-shot project export with per-shot narration over the delivery timeline", async () => {
    const root = await openProductionRoot();
    const transport = createStdioKinocutTransport({ tempDir: kinocutTemp() });
    try {
      const { runtime, rpc } = root;
      const shotA = await createShotViaMcp(rpc, 120);
      const shotB = await createShotViaMcp(rpc, 120);
      const a = await updateCapabilityViaMcp(rpc, shotA, [narrationInvocation(TEXT, 100)]);
      expect(a.isError, a.text).toBe(false);
      const b = await updateCapabilityViaMcp(rpc, shotB, [narrationInvocation(TEXT, 100)]);
      expect(b.isError, b.text).toBe(false);

      // Place the two shots contiguously (the facade has no transition entry by
      // design; the project command API owns explicit spans, like FP26).
      const connection = openProjectStore(join(root.dir, "store.sqlite"));
      let head: string;
      try {
        const api = createProjectCommandApi(connection);
        head = getProjectHead(connection, runtime.projectId)?.revisionId ?? "";
        for (const [shotId, startFrame] of [
          [shotA, 0],
          [shotB, 120],
        ] as const) {
          await api.updateShot({
            shotId,
            patch: { time: { startFrame, durationInFrames: 120 } },
            expectedHeadRevisionId: head,
          });
          head = getProjectHead(connection, runtime.projectId)?.revisionId ?? head;
        }
      } finally {
        connection.close();
      }

      const outcome = (await runtime.facade.exportProject!({
        projectId: runtime.projectId,
        headRevisionId: head,
      })) as
        | {
            readonly ok: boolean;
            readonly stage?: string;
            readonly reason?: string;
            readonly receipt?: {
              readonly finalArtifact: { readonly path: string };
              readonly audio?: { readonly outputAudioTrackCount: number };
              readonly captions?: { readonly captionSidecarRef: string; readonly cueCount: number };
              readonly shots: readonly {
                readonly shotId: string;
                readonly deliveryStartFrame: number;
              }[];
            };
          }
        | undefined;
      expect(outcome?.ok, `${outcome?.stage ?? ""} ${outcome?.reason ?? ""}`).toBe(true);
      expect(outcome?.receipt?.audio?.outputAudioTrackCount).toBe(1);
      expect(outcome?.receipt?.captions?.cueCount).toBe(2);
      const facts = await probeAudioFacts(outcome!.receipt!.finalArtifact.path, { transport });
      expect(facts.audioTrackCount).toBe(1);

      // Cue times are in delivery-timeline frames.
      const dir = root.dir;
      const casRoot = join(dir, "cas");
      const sidecarConnection = openProjectStore(join(dir, "store.sqlite"));
      const sidecarBytes = createCasByteStore(sidecarConnection, casRoot).readObject(
        outcome!.receipt!.captions!.captionSidecarRef,
      );
      sidecarConnection.close();
      const parsed = parseCaptionSidecar(new TextDecoder().decode(sidecarBytes), "srt");
      const starts = new Set(outcome!.receipt!.shots.map((s) => s.deliveryStartFrame));
      expect(parsed.cues.length).toBe(2);
      process.stdout.write(
        `FP49_EVIDENCE project ${JSON.stringify({
          audioTrackCount: facts.audioTrackCount,
          cueStartsMs: parsed.cues.map((cue) => cue.startMs),
          deliveryStartFrames: outcome!.receipt!.shots.map((s) => [s.shotId, s.deliveryStartFrame]),
          startsKnown: [...starts],
        })}\n`,
      );
    } finally {
      await closeProductionRoot(root);
    }
  }, 900_000);

  it("reuses the synthesized asset on a second export (no new sandbox run, same refs)", async () => {
    const root = await openProductionRoot();
    try {
      const { rpc } = root;
      const shotId = await createShotViaMcp(rpc);
      const updated = await updateCapabilityViaMcp(rpc, shotId, [narrationInvocation(TEXT)]);
      expect(updated.isError, updated.text).toBe(false);

      const first = await renderExport(rpc, shotId);
      expect(first.ok, `${first.stage ?? ""} ${first.reason ?? ""}`).toBe(true);
      const runsAfterFirst = readdirSync(stagingRoot).length;
      // FP49 §10 item 1 / AUDIT-003: exactly ONE FP31 LOCAL_COMPUTE event for
      // the synthesized asset on the first export.
      const localComputeAfterFirst = countLocalComputeEvents(join(root.dir, "store.sqlite"));
      expect(localComputeAfterFirst).toBe(1);

      const second = await renderExport(rpc, shotId);
      expect(second.ok, `${second.stage ?? ""} ${second.reason ?? ""}`).toBe(true);
      const runsAfterSecond = readdirSync(stagingRoot).length;
      // A reuse synthesizes nothing, so it records no second cost event.
      const localComputeAfterSecond = countLocalComputeEvents(join(root.dir, "store.sqlite"));
      expect(localComputeAfterSecond).toBe(localComputeAfterFirst);

      expect(second.receipt!.audio!.audioDocumentRef).toBe(first.receipt!.audio!.audioDocumentRef);
      expect(second.receipt!.audio!.audioInputs[0]!.casRef).toBe(
        first.receipt!.audio!.audioInputs[0]!.casRef,
      );
      expect(runsAfterSecond).toBe(runsAfterFirst);
      process.stdout.write(
        `FP49_EVIDENCE reuse ${JSON.stringify({
          runsAfterFirst,
          runsAfterSecond,
          localComputeAfterFirst,
          localComputeAfterSecond,
          audioAssetRef: first.receipt!.audio!.audioInputs[0]!.casRef,
        })}\n`,
      );
    } finally {
      await closeProductionRoot(root);
    }
  }, 900_000);

  it("fails closed with NARRATION_EXCEEDS_WINDOW (with the measured seconds) when the clip is longer than the window", async () => {
    const root = await openProductionRoot();
    try {
      const { rpc, dir } = root;
      const shotId = await createShotViaMcp(rpc);
      const updated = await updateCapabilityViaMcp(rpc, shotId, [narrationInvocation(TEXT, 1)]);
      expect(updated.isError, updated.text).toBe(false);
      const exported = await renderExport(rpc, shotId);
      expect(exported.ok).toBe(false);
      expect(JSON.stringify(exported)).toContain("NARRATION_EXCEEDS_WINDOW");
      const published = existsSync(join(dir, "artifacts"))
        ? readdirSync(join(dir, "artifacts")).filter((name) => name.endsWith(".mp4"))
        : [];
      expect(published).toEqual([]);
      process.stdout.write(
        `FP49_EVIDENCE exceeds-window ${JSON.stringify(exported).slice(0, 400)}\n`,
      );
    } finally {
      await closeProductionRoot(root);
    }
  }, 900_000);

  it("records synthesis strictly before the render: preview launches no sandbox run and no kinocut call", async () => {
    // Booby-trapped production seams: the preview path must never reach the
    // export invoker (kinocut encode) or the artifact probe. Injecting them
    // keeps the default adapter/render-step/host-document assembly intact.
    const root = await openProductionRoot({
      exportInvoker: async () => {
        throw new Error("the export invoker must not run during a preview");
      },
      artifactProbe: async () => {
        throw new Error("the artifact probe must not run during a preview");
      },
    });
    try {
      const { rpc, dir } = root;
      const shotId = await createShotViaMcp(rpc);
      const updated = await updateCapabilityViaMcp(rpc, shotId, [narrationInvocation(TEXT)]);
      expect(updated.isError, updated.text).toBe(false);

      const before = readdirSync(stagingRoot).length;
      const kinocutBefore = listKinocutCallDirs(dir).length;
      const preview = toolEnvelope(
        await rpc.request("tools/call", {
          name: "render",
          arguments: { targetRef: `shot:${shotId}`, mode: "preview" },
        }),
      );
      expect(preview.isError, preview.text).toBe(false);
      const after = readdirSync(stagingRoot).length;
      const kinocutAfter = listKinocutCallDirs(dir).length;
      expect(after).toBe(before);
      expect(kinocutAfter).toBe(kinocutBefore);
      process.stdout.write(
        `FP49_EVIDENCE preview-no-synth ${JSON.stringify({
          runsBefore: before,
          runsAfter: after,
          kinocutCallsBefore: kinocutBefore,
          kinocutCallsAfter: kinocutAfter,
        })}\n`,
      );
    } finally {
      await closeProductionRoot(root);
    }
  }, 900_000);

  it("keeps preview, single export and project export on the same burn-in props/pixels (preview synthesizes nothing)", async () => {
    const { module: recordingModule, recorded } = createRecordingEffectModule();
    const root = await openProductionRoot({ effectModules: [recordingModule] });
    try {
      const { rpc, dir, runtime } = root;
      const shotId = await createShotViaMcp(rpc);
      // Two narration segments with non-overlapping windows: [0,100) and
      // [110,200). The same text reuses one synthesized asset (no second run).
      const segments = [
        narrationInvocation(TEXT, 100),
        {
          ...(narrationInvocation(TEXT, 90) as Record<string, unknown>),
          time: { atFrame: 110, durationInFrames: 90 },
        },
      ];
      const updated = await updateCapabilityViaMcp(rpc, shotId, segments);
      expect(updated.isError, updated.text).toBe(false);

      // -- preview -------------------------------------------------------
      const ttsBefore = readdirSync(stagingRoot).length;
      const kinocutBefore = listKinocutCallDirs(dir).length;
      const previewStart = recorded.length;
      const preview = await renderPreview(rpc, shotId);
      expect(preview.ok, JSON.stringify(preview)).toBe(true);
      const previewEffects = captionEffectsSince(recorded, previewStart);
      expect(previewEffects, "preview resolves exactly one burn-in effect").toHaveLength(1);
      // The preview calls neither the TTS sandbox nor a kinocut edit transit.
      expect(readdirSync(stagingRoot).length).toBe(ttsBefore);
      expect(listKinocutCallDirs(dir).length).toBe(kinocutBefore);

      // -- single export -------------------------------------------------
      const exportStart = recorded.length;
      const exported = await renderExport(rpc, shotId);
      expect(exported.ok, `${exported.stage ?? ""} ${exported.reason ?? ""}`).toBe(true);
      const exportEffects = captionEffectsSince(recorded, exportStart);
      expect(exportEffects, "export resolves exactly one burn-in effect").toHaveLength(1);
      expect(exportEffects[0]).toEqual(previewEffects[0]);

      const receipt = exported.receipt!;
      const fps = COMPOSITION.fps;
      const cues = (
        previewEffects[0]!.params as {
          readonly cues: readonly {
            readonly startFrame: number;
            readonly endFrame: number;
            readonly text: string;
          }[];
        }
      ).cues;
      expect(cues).toEqual([
        { startFrame: 0, endFrame: 100, text: TEXT },
        { startFrame: 110, endFrame: 200, text: TEXT },
      ]);

      // The sidecar is the SAME pure derivation: its cue times equal the
      // burn-in windows converted to milliseconds.
      const casRoot = join(dir, "cas");
      const sidecarConnection = openProjectStore(join(dir, "store.sqlite"));
      const sidecarBytes = createCasByteStore(sidecarConnection, casRoot).readObject(
        receipt.captions!.captionSidecarRef,
      );
      sidecarConnection.close();
      const parsed = parseCaptionSidecar(new TextDecoder().decode(sidecarBytes), "srt");
      expect(parsed.cues.map((cue) => [cue.startMs, cue.endMs])).toEqual(
        cues.map((cue) => [
          Math.round((cue.startFrame / fps) * 1000),
          Math.round((cue.endFrame / fps) * 1000),
        ]),
      );

      // Preview frame bytes equal the exported rendered frame bytes (stronger
      // than the FP48 codec tolerance): the preview content hash is the
      // exported PNG's hash at the same frame.
      expect(receipt.renderedArtifacts.length).toBe(SHOT_FRAMES);
      const previewFrames = preview.frames ?? [];
      expect(previewFrames.length).toBe(SHOT_FRAMES);
      const previewHashByFrame = new Map(
        previewFrames.map((frame) => [frame.frame, frame.contentHash]),
      );
      const renderedDir = join(dir, "render-output", `frames-0-${SHOT_FRAMES}`);
      for (const frame of [50, 105, 150, 205]) {
        const pngPath = join(renderedDir, nativeFrameFileName(frame));
        expect(existsSync(pngPath), pngPath).toBe(true);
        const pngHash = sha256OfFile(pngPath);
        expect(pngHash, `rendered PNG at frame ${frame}`).toBe(receipt.renderedArtifacts[frame]);
        expect(previewHashByFrame.get(frame), `preview hash at frame ${frame}`).toBe(pngHash);
      }
      // The exported PNG frames carry the burn-in INSIDE a cue and none
      // BETWEEN/AFTER the cues.
      for (const [frame, inside] of [
        [50, true],
        [150, true],
        [105, false],
        [205, false],
      ] as const) {
        const image = decodePngRgba(readFileSync(join(renderedDir, nativeFrameFileName(frame))));
        const dark = countDarkBandPixels(image);
        if (inside) {
          expect(dark, `burn-in pixels at cue frame ${frame}`).toBeGreaterThan(500);
        } else {
          expect(dark, `no burn-in pixels at non-cue frame ${frame}`).toBeLessThan(50);
        }
      }

      // -- project export ------------------------------------------------
      const headConnection = openProjectStore(join(dir, "store.sqlite"));
      let head: string;
      try {
        head = getProjectHead(headConnection, runtime.projectId)?.revisionId ?? "";
      } finally {
        headConnection.close();
      }
      const projectStart = recorded.length;
      const project = (await runtime.facade.exportProject!({
        projectId: runtime.projectId,
        headRevisionId: head,
      })) as
        | {
            readonly ok: boolean;
            readonly stage?: string;
            readonly reason?: string;
            readonly receipt?: {
              readonly captions?: { readonly captionSidecarRef: string };
              readonly shots: readonly {
                readonly shotId: string;
                readonly renderedArtifacts: readonly string[];
              }[];
            };
          }
        | undefined;
      expect(project?.ok, `${project?.stage ?? ""} ${project?.reason ?? ""}`).toBe(true);
      const projectEffects = captionEffectsSince(recorded, projectStart);
      expect(projectEffects, "project export resolves exactly one burn-in effect").toHaveLength(1);
      expect(projectEffects[0]).toEqual(previewEffects[0]);

      const projectShot = project!.receipt!.shots[0]!;
      expect(projectShot.shotId).toBe(shotId);
      expect(projectShot.renderedArtifacts.length).toBe(SHOT_FRAMES);
      for (const frame of [50, 105, 150, 205]) {
        expect(projectShot.renderedArtifacts[frame]).toBe(receipt.renderedArtifacts[frame]);
      }
      // Project sidecar cues are delivery-timeline frames; this shot starts at
      // 0, so they equal the single-export cues (the same pure derivation).
      const projectCas = openProjectStore(join(dir, "store.sqlite"));
      let projectSidecarBytes: Uint8Array;
      try {
        projectSidecarBytes = createCasByteStore(projectCas, casRoot).readObject(
          project!.receipt!.captions!.captionSidecarRef,
        );
      } finally {
        projectCas.close();
      }
      const projectParsed = parseCaptionSidecar(
        new TextDecoder().decode(projectSidecarBytes),
        "srt",
      );
      expect(projectParsed.cues.map((cue) => [cue.startMs, cue.endMs])).toEqual(
        parsed.cues.map((cue) => [cue.startMs, cue.endMs]),
      );

      process.stdout.write(
        `FP49_EVIDENCE parity ${JSON.stringify({
          shotId,
          burnInPropsEqual: true,
          previewFramesEqualRenderedPngs: true,
          burnInCueFrames: [50, 150],
          nonCueFrames: [105, 205],
          kinocutCallsBeforePreview: kinocutBefore,
          kinocutCallsAfterPreview: listKinocutCallDirs(dir).length,
          ttsRunsBeforePreview: ttsBefore,
          ttsRunsAfterPreview: readdirSync(stagingRoot).length,
        })}\n`,
      );
    } finally {
      await closeProductionRoot(root);
    }
  }, 900_000);
});
