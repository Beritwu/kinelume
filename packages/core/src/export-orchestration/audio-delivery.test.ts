// FP24-audio-mix-mux-measure 鈥?atomic-export audio delivery stage
// (ACR-FACTORY-FP24-001 搂6 items 2 and 4).
//
// Proves, on a real SQLite store and real files:
//   * when an AudioDocument is declared, the mixed artifact becomes the delivered
//     artifact and the receipt carries the additive `audio` block (inputs + mux
//     settings), with audio lineage recorded as provenance edges;
//   * a declared-audio output with no audio stream fails closed;
//   * a mix+mux failure fails closed and publishes nothing;
//   * declaring audio without a mix+mux invoker fails closed;
//   * the video-only path is unchanged when no audio is declared.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  getEdgesTo,
  insertRevision,
  openProjectStore,
  recordEdge,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readProjectEntity } from "../commands/read-model.js";
import type { FramesAdapterOutput, RendererAdapter, StillAdapterOutput } from "../renderer-adapter/index.js";
import { resolveRendererAdapter } from "../renderer-adapter/index.js";
import {
  performAtomicExport,
  sha256OfBuffer,
  type AtomicExportOptions,
  type AudioMixMuxInvoker,
  type ExportInvoker,
  type ExportInvokerResult,
  type RenderedArtifact,
  type RenderStep,
  type RenderStepResult,
} from "./index.js";

const PROJECT_ID = "proj-fp24-audio";
const SHOT_ID = "shot-1";
const ASSET_HASH = `sha256:${"a".repeat(64)}`;
const OTHER_HASH = `sha256:${"b".repeat(64)}`;
const AUDIO_DOC_REF = `sha256:${"c".repeat(64)}`;
const NARRATION_REF = `sha256:${"d".repeat(64)}`;
const TOOLCHAIN = "node-22/chrome/ffmpeg-7";
const RECORDED_AT = "2026-10-15T00:00:00.000Z";
const COMPOSITION = { width: 64, height: 64, fps: 30, durationInFrames: 30 };

let tempDir: string;
let workDir: string;
let finalDir: string;

function makeAdapter(): RendererAdapter {
  return resolveRendererAdapter({
    rendererId: "remotion",
    rendererVersion: "chrome-1",
    capabilities: { still: true, range: true, video: false },
    async renderStill(): Promise<StillAdapterOutput> {
      return {
        kind: "still",
        rendererId: "remotion",
        rendererVersion: "chrome-1",
        preview_mode: "same_pipeline_lowq",
        reference_eligible: true,
        diagnostics: [],
        frame: 0,
        contentHash: `sha256:${"0".repeat(64)}`,
        format: "png",
      };
    },
    async renderRange(): Promise<FramesAdapterOutput> {
      return {
        kind: "frames",
        rendererId: "remotion",
        rendererVersion: "chrome-1",
        preview_mode: "same_pipeline_lowq",
        reference_eligible: true,
        diagnostics: [],
        startFrame: 0,
        endFrame: 1,
        frames: [],
      };
    },
  });
}

function openSeededStore(name: string): ProjectStoreConnection {
  const connection = openProjectStore(join(tempDir, `${name}.sqlite`));
  runMigrations(connection);
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(PROJECT_ID, "0.1", JSON.stringify(COMPOSITION), 1);
  connection.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)",
    )
    .run(SHOT_ID, PROJECT_ID, 0, 0, 30);
  connection.db
    .prepare(
      "INSERT INTO renderer_bindings (shot_id, renderer_id, document_kind, document_ref, deterministic_json) " +
        "VALUES (?, ?, ?, ?, NULL)",
    )
    .run(SHOT_ID, "remotion", "remotion-composition", ASSET_HASH);
  connection.db
    .prepare(
      "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) VALUES (?, ?, ?, ?)",
    )
    .run(ASSET_HASH, "document", "documents/aa/doc.ts", RECORDED_AT);
  // Audio assets must be known asset references for the audio provenance edges
  // (an `asset` endpoint must reference cas_assets or an admitted document).
  for (const [hash, rel] of [
    [AUDIO_DOC_REF, "audio/document.json"],
    [NARRATION_REF, "audio/narration.wav"],
  ] as const) {
    connection.db
      .prepare(
        "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) VALUES (?, ?, ?, ?)",
      )
      .run(hash, "audio", rel, RECORDED_AT);
  }
  const project = readProjectEntity(connection, PROJECT_ID);
  if (project === null) throw new Error("seed project missing");
  const revision = insertRevision(connection, {
    projectId: PROJECT_ID,
    snapshot: project as unknown as Record<string, unknown>,
    parentRevisionId: null,
    createdAt: RECORDED_AT,
  });
  recordEdge(connection, {
    edgeKind: "data",
    fromNodeKind: "asset",
    fromNodeId: ASSET_HASH,
    toNodeKind: "shot",
    toNodeId: SHOT_ID,
    revisionId: revision.revisionId,
    recordedAt: RECORDED_AT,
  });
  return connection;
}

function makeInvoker(): ExportInvoker {
  return async (request): Promise<ExportInvokerResult> => {
    const bytes = Buffer.from("video-only-output");
    writeFileSync(request.outputSpec.outputPath, bytes);
    const contentHash = sha256OfBuffer(bytes);
    return {
      inputTimelineHash: OTHER_HASH,
      invocation: {
        operation: "edit",
        command: "kino",
        argv: ["edit", request.outputSpec.outputPath],
        kinocutVersion: "1.16.0",
        timelineHash: OTHER_HASH,
      },
      output: {
        path: request.outputSpec.outputPath,
        contentHash,
        sizeBytes: bytes.byteLength,
        mimeType: "video/mp4",
        durationSeconds: 1,
        resolution: "64x64",
      },
      resourceUsage: { wallClockMs: 1, stdoutBytes: 0, stderrBytes: 0, timelineBytes: 0 },
      frameEvidence: null,
      diagnostics: [],
    };
  };
}

function artifact(): RenderedArtifact {
  const path = join(workDir, "frame-0.png");
  writeFileSync(path, Buffer.from("rendered-frame-0"));
  return { path, contentHash: sha256OfBuffer(Buffer.from("rendered-frame-0")), format: "png" };
}

function stepWith(): RenderStep {
  return async (): Promise<RenderStepResult> => ({
    artifacts: [artifact()],
    executedDocument: { ref: ASSET_HASH, kind: "remotion-composition", version: "1", admissionId: -1 },
  });
}

function audioRequest(): NonNullable<AtomicExportOptions["audio"]> {
  return {
    audioDocumentRef: AUDIO_DOC_REF,
    tracks: [
      { casRef: NARRATION_REF, path: join(workDir, "narration.wav"), startSeconds: 0, gain: 1, fadeInSeconds: 0.5 },
    ],
    keepSourceAudio: false,
  };
}

function baseOptions(overrides: Partial<AtomicExportOptions> = {}): AtomicExportOptions {
  return {
    requirement: { assetForm: "procedural-2d" },
    adapters: [makeAdapter()],
    exportInvoker: makeInvoker(),
    toolchainVersion: TOOLCHAIN,
    outputSpec: { outputPath: join(finalDir, "delivery.mp4"), format: "mp4" },
    finalArtifactDirectory: finalDir,
    recordedAt: RECORDED_AT,
    ...overrides,
  };
}

/** A mix+mux invoker that writes a mixed artifact with a distinct content hash. */
function mixInvoker(overrides: Partial<{ trackCount: number }> = {}): AudioMixMuxInvoker {
  return async (request) => {
    const bytes = Buffer.from("mixed-video-audio-output");
    writeFileSync(request.outputPath, bytes);
    return {
      output: {
        path: request.outputPath,
        contentHash: sha256OfBuffer(bytes),
        sizeBytes: bytes.byteLength,
        mimeType: "video/mp4",
        durationSeconds: 1,
        resolution: null,
      },
      audioInputs: request.tracks.map((track) => ({
        casRef: track.casRef,
        startSeconds: track.startSeconds,
        gain: track.gain,
        fadeInSeconds: track.fadeInSeconds ?? null,
        fadeOutSeconds: track.fadeOutSeconds ?? null,
      })),
      muxSettings: {
        keepSourceAudio: request.keepSourceAudio,
        audioBitrate: request.audioBitrate ?? null,
        trackCount: request.tracks.length,
      },
      outputAudioTrackCount: overrides.trackCount ?? 1,
      kinocutVersion: "1.16.1",
      diagnostics: [],
    };
  };
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp24-audio-"));
  workDir = mkdtempSync(join(tmpdir(), "motion-fp24-audio-work-"));
  finalDir = mkdtempSync(join(tmpdir(), "motion-fp24-audio-final-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });
  rmSync(finalDir, { recursive: true, force: true });
});

describe("FP24 audio delivery stage in atomic export", () => {
  it("delivers the mixed artifact and records the additive audio receipt + lineage", async () => {
    const connection = openSeededStore("success");
    try {
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderStep: stepWith(), audio: audioRequest(), mixAndMuxInvoker: mixInvoker() }),
      );
      expect(
        outcome.ok ? "ok" : `${outcome.stage}:${outcome.reason}:${outcome.diagnostics.map((d) => d.message).join("|")}`,
      ).toBe("ok");
      if (!outcome.ok) throw new Error("unreachable");
      const { receipt } = outcome;
      expect(receipt.audio).toBeDefined();
      expect(receipt.audio?.audioDocumentRef).toBe(AUDIO_DOC_REF);
      expect(receipt.audio?.outputAudioTrackCount).toBe(1);
      expect(receipt.audio?.muxSettings.trackCount).toBe(1);
      expect(receipt.audio?.audioInputs.map((i) => i.casRef)).toEqual([NARRATION_REF]);
      // The published artifact is the MIXED artifact, not the video-only one.
      expect(receipt.finalArtifact.contentHash).toBe(sha256OfBuffer(Buffer.from("mixed-video-audio-output")));

      // Audio lineage: the AudioDocument and each input asset reach the final artifact.
      const audioDocEdges = getEdgesTo(connection, "final_artifact", receipt.finalArtifact.contentHash).filter(
        (e) => e.fromNodeKind === "asset",
      );
      const froms = audioDocEdges.map((e) => e.fromNodeId);
      expect(froms).toContain(AUDIO_DOC_REF);
      expect(froms).toContain(NARRATION_REF);
      expect(readdirSync(finalDir)).toHaveLength(1);
    } finally {
      connection.close();
    }
  });

  it("fails closed when a declared audio output carries no audio stream", async () => {
    const connection = openSeededStore("no-stream");
    try {
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({
          renderStep: stepWith(),
          audio: audioRequest(),
          mixAndMuxInvoker: mixInvoker({ trackCount: 0 }),
        }),
      );
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected refusal");
      expect(outcome.reason).toBe("EXPORT_AUDIO_STREAM_MISSING");
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });

  it("fails closed when the mix+mux invoker throws a AUDIO_STREAM_MISSING error", async () => {
    const connection = openSeededStore("throws");
    try {
      const throwing: AudioMixMuxInvoker = async () => {
        const error = new Error("audio declared but no stream") as Error & { code: string };
        error.code = "AUDIO_STREAM_MISSING";
        throw error;
      };
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderStep: stepWith(), audio: audioRequest(), mixAndMuxInvoker: throwing }),
      );
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected refusal");
      expect(outcome.reason).toBe("EXPORT_AUDIO_STREAM_MISSING");
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });

  it("fails closed when audio is declared but no mix+mux invoker is supplied", async () => {
    const connection = openSeededStore("no-invoker");
    try {
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderStep: stepWith(), audio: audioRequest() }),
      );
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected refusal");
      expect(outcome.reason).toBe("EXPORT_AUDIO_FAILED");
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });

  it("leaves the video-only receipt unchanged when no audio is declared", async () => {
    const connection = openSeededStore("video-only");
    try {
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderStep: stepWith() }),
      );
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error(`expected success: ${outcome.reason}`);
      expect(outcome.receipt.audio).toBeUndefined();
      expect(outcome.receipt.finalArtifact.contentHash).toBe(sha256OfBuffer(Buffer.from("video-only-output")));
    } finally {
      connection.close();
    }
  });
});
