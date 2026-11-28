// FP25-caption-track �?atomic-export caption sidecar delivery stage
// (ACR-FACTORY-FP25-001 §6 items 3 and 4).
//
// Proves, on a real SQLite store and real files:
//   * when a CaptionTrack is declared, the SRT/WebVTT sidecar is serialized,
//     written through the shared CAS byte writer, published atomically with the
//     delivery, and the receipt carries the additive `captions` block with a
//     sidecar ref that a standard parser reads back to the track's cue times;
//   * caption lineage is recorded as provenance edges;
//   * declaring captions without a cue, out of range, overlapping, end-before-
//     start, empty text or markup injection fails closed and publishes nothing;
//   * the video-only path is unchanged when no captions are declared.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  getEdgesTo,
  insertRevision,
  openProjectStore,
  parseCaptionSidecar,
  putCaptionTrack,
  recordEdge,
  runMigrations,
  type CaptionTrack,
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
  type ExportInvoker,
  type ExportInvokerResult,
  type RenderedArtifact,
  type RenderStep,
  type RenderStepResult,
} from "./index.js";

const PROJECT_ID = "proj-fp25";
const SHOT_ID = "shot-1";
const ASSET_HASH = `sha256:${"a".repeat(64)}`;
const OTHER_HASH = `sha256:${"b".repeat(64)}`;
const TOOLCHAIN = "node-22/chrome/ffmpeg-7";
const RECORDED_AT = "2026-10-16T00:00:00.000Z";
const COMPOSITION = { width: 64, height: 64, fps: 30, durationInFrames: 30 };

let tempDir: string;
let workDir: string;
let finalDir: string;
let casRoot: string;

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

function track(cues: CaptionTrack["cues"], language = "en"): CaptionTrack {
  return { schemaVersion: "0.1", language, cues };
}

/** Writes the track through the store (registers the CAS asset) and returns its ref. */
function seedTrack(connection: ProjectStoreConnection, document: CaptionTrack): string {
  return putCaptionTrack(connection, casRoot, { projectId: PROJECT_ID, document }).ref;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp25-export-"));
  workDir = mkdtempSync(join(tmpdir(), "motion-fp25-export-work-"));
  finalDir = mkdtempSync(join(tmpdir(), "motion-fp25-export-final-"));
  casRoot = mkdtempSync(join(tmpdir(), "motion-fp25-export-cas-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });
  rmSync(finalDir, { recursive: true, force: true });
  rmSync(casRoot, { recursive: true, force: true });
});

describe("FP25 caption sidecar delivery in atomic export", () => {
  it("delivers the sidecar, records the additive captions receipt + lineage, and the sidecar parses to the cue times", async () => {
    const connection = openSeededStore("success");
    try {
      const document = track([
        { startFrame: 0, endFrame: 10, text: "Hello" },
        { startFrame: 10, endFrame: 30, text: "World" },
      ]);
      const trackRef = seedTrack(connection, document);
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({
          renderStep: stepWith(),
          captions: { captionTrackRef: trackRef, track: document, format: "srt", casRoot },
        }),
      );
      expect(
        outcome.ok ? "ok" : `${outcome.stage}:${outcome.reason}:${outcome.diagnostics.map((d) => d.message).join("|")}`,
      ).toBe("ok");
      if (!outcome.ok) throw new Error("unreachable");
      const { receipt } = outcome;
      expect(receipt.captions).toBeDefined();
      expect(receipt.captions?.captionTrackRef).toBe(trackRef);
      expect(receipt.captions?.format).toBe("srt");
      expect(receipt.captions?.cueCount).toBe(2);
      expect(receipt.captions?.fps).toBe(30);

      // The published sidecar parses with a standard parser; cue times match the track.
      const files = readdirSync(finalDir);
      const sidecarFile = files.find((name) => name.endsWith(".srt"));
      expect(sidecarFile).toBeDefined();
      expect(receipt.captions?.captionSidecarRef).toBe(
        `sha256:${(sidecarFile ?? "").replace(/\.srt$/, "")}`,
      );
      const parsed = parseCaptionSidecar(
        readFileSync(join(finalDir, sidecarFile as string), "utf8"),
        "srt",
      );
      expect(parsed.cues.map((cue) => ({ startMs: cue.startMs, endMs: cue.endMs }))).toEqual([
        { startMs: 0, endMs: 333 },
        { startMs: 333, endMs: 1000 },
      ]);

      // Caption lineage: the CaptionTrack and the sidecar reach the final artifact.
      const captionEdges = getEdgesTo(connection, "final_artifact", receipt.finalArtifact.contentHash).filter(
        (edge) => edge.fromNodeKind === "asset",
      );
      const froms = captionEdges.map((edge) => edge.fromNodeId);
      expect(froms).toContain(trackRef);
      expect(froms).toContain(receipt.captions?.captionSidecarRef);
    } finally {
      connection.close();
    }
  });

  it("fails closed and publishes nothing for an out-of-range cue (beyond duration)", async () => {
    const connection = openSeededStore("range");
    try {
      const document = track([{ startFrame: 0, endFrame: 60, text: "Too long" }]);
      const trackRef = seedTrack(connection, document);
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({
          renderStep: stepWith(),
          captions: { captionTrackRef: trackRef, track: document, format: "srt", casRoot },
        }),
      );
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected refusal");
      expect(outcome.reason).toBe("EXPORT_CAPTIONS_OUT_OF_RANGE");
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });

  it("fails closed for overlapping cues, end-before-start and markup injection", async () => {
    const cases: ReadonlyArray<CaptionTrack> = [
      track([
        { startFrame: 0, endFrame: 20, text: "a" },
        { startFrame: 10, endFrame: 25, text: "b" },
      ]),
      track([{ startFrame: 20, endFrame: 10, text: "a" }]),
      track([{ startFrame: 0, endFrame: 10, text: "<script>x</script>" }]),
    ];
    for (const [index, document] of cases.entries()) {
      const connection = openSeededStore(`neg-${index}`);
      try {
        // A track that is invalid is refused by the store; seed the ref via a
        // valid sibling track is impossible, so write the invalid document's
        // bytes as a registered asset directly and pass the raw ref through.
        const ref = `sha256:${String(index).repeat(64)}`;
        connection.db
          .prepare(
            "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) VALUES (?, ?, ?, ?)",
          )
          .run(ref, "caption-track", `documents/${index}`, RECORDED_AT);
        const outcome = await performAtomicExport(
          connection,
          PROJECT_ID,
          SHOT_ID,
          baseOptions({
            renderStep: stepWith(),
            captions: { captionTrackRef: ref, track: document, format: "srt", casRoot },
          }),
        );
        expect(outcome.ok).toBe(false);
        if (outcome.ok) throw new Error("expected refusal");
        expect(outcome.reason).toBe("EXPORT_CAPTIONS_OUT_OF_RANGE");
        expect(readdirSync(finalDir)).toHaveLength(0);
      } finally {
        connection.close();
      }
    }
  });

  it("fails closed for empty text and for declared captions with no cue", async () => {
    // Empty text after trim.
    {
      const connection = openSeededStore("empty");
      try {
        const ref = `sha256:${"e".repeat(64)}`;
        connection.db
          .prepare(
            "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) VALUES (?, ?, ?, ?)",
          )
          .run(ref, "caption-track", "documents/e", RECORDED_AT);
        const outcome = await performAtomicExport(
          connection,
          PROJECT_ID,
          SHOT_ID,
          baseOptions({
            renderStep: stepWith(),
            captions: { captionTrackRef: ref, track: track([{ startFrame: 0, endFrame: 10, text: "   " }]), format: "srt", casRoot },
          }),
        );
        expect(outcome.ok).toBe(false);
        if (outcome.ok) throw new Error("expected refusal");
        expect(outcome.reason).toBe("EXPORT_CAPTIONS_MISSING");
        expect(readdirSync(finalDir)).toHaveLength(0);
      } finally {
        connection.close();
      }
    }
    // Declared but no cue.
    {
      const connection = openSeededStore("nocue");
      try {
        const ref = `sha256:${"f".repeat(64)}`;
        connection.db
          .prepare(
            "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) VALUES (?, ?, ?, ?)",
          )
          .run(ref, "caption-track", "documents/f", RECORDED_AT);
        const outcome = await performAtomicExport(
          connection,
          PROJECT_ID,
          SHOT_ID,
          baseOptions({
            renderStep: stepWith(),
            captions: { captionTrackRef: ref, track: track([]), format: "srt", casRoot },
          }),
        );
        expect(outcome.ok).toBe(false);
        if (outcome.ok) throw new Error("expected refusal");
        expect(outcome.reason).toBe("EXPORT_CAPTIONS_MISSING");
        expect(readdirSync(finalDir)).toHaveLength(0);
      } finally {
        connection.close();
      }
    }
  });

  it("leaves the video-only receipt unchanged when no captions are declared", async () => {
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
      expect(outcome.receipt.captions).toBeUndefined();
      expect(readdirSync(finalDir)).toHaveLength(1);
    } finally {
      connection.close();
    }
  });
});
