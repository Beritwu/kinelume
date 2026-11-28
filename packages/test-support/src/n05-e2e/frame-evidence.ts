// N05-FIX-01 — real frame evidence for the gated real-kinocut suite.
//
// Why this exists: the pinned kinocut returns `thumbnail_base64: null` for the
// single-shot `create-from-images` export (recorded raw in
// docs/construction/VM-FACTORY-001/N05-FIX-01-evidence/raw/kinocut-calls.json),
// and the production export contract allows `receipt.frameEvidence === null`.
// So the suite no longer gets a thumbnail from the export; it obtains real frame
// evidence by running a real `extract-frame` on the FINAL exported MP4 through
// the existing Kinocut client (`extractFrames` from @motion/export-ffmpeg).
// This module starts no FFmpeg process of its own (I-13): the only decode path
// is the Kinocut transport.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { extractFrames, type KinocutTransport } from "@motion/export-ffmpeg";

import type { N05EndToEndResult } from "./harness.js";

/** Real frame evidence extracted from the artifact exported in the same run. */
export interface N05ExtractedFrameEvidence {
  readonly kind: "kinocut-extract-frame";
  /** Content address of the exported MP4 as recorded in the export receipt. */
  readonly artifactContentHash: string;
  readonly artifactPath: string;
  /** Extract parameters. */
  readonly fps: number;
  readonly frameIndex: number;
  readonly timeSeconds: number;
  readonly frameCount: number;
  /** `sha256:` of the extracted PNG bytes, computed by the existing client. */
  readonly frameSha256: string;
  readonly framePath: string;
  readonly frameSizeBytes: number;
}

export interface ExtractN05FrameOptions {
  readonly transport: KinocutTransport;
  /** Directory the extracted PNG is written into (must be under `allowedRoots`). */
  readonly outputDir: string;
  /** Frame index to extract; defaults to 1 (the middle of the 3-frame fixture). */
  readonly frameIndex?: number;
  readonly fps: number;
}

/**
 * Extract one real frame from the final exported MP4 of `result` through the
 * Kinocut `extract-frame` command and relate it to the exported artifact.
 *
 * Fails closed: the exported file's hash must equal the receipt's final-artifact
 * hash, otherwise the frame would not be proven to come from that export.
 */
export async function extractN05FrameEvidenceViaKinocut(
  result: N05EndToEndResult,
  options: ExtractN05FrameOptions,
): Promise<N05ExtractedFrameEvidence> {
  const receipt = result.receipt;
  if (receipt === null || !result.outcome.ok) {
    throw new Error("extractN05FrameEvidenceViaKinocut requires a successful end-to-end run");
  }
  const artifactPath = receipt.finalArtifact.path;
  const frameIndex = options.frameIndex ?? 1;
  // The path policy requires every allowed root to exist.
  mkdirSync(options.outputDir, { recursive: true });
  const extraction = await extractFrames(
    {
      artifactPath,
      fps: options.fps,
      indexes: [frameIndex],
      outputDir: options.outputDir,
      allowedRoots: [dirname(artifactPath), options.outputDir],
    },
    { transport: options.transport },
  );
  const frame = extraction.frames[0];
  if (frame === undefined) throw new Error("kinocut extract-frame returned no frame");
  if (extraction.artifact.sha256 !== receipt.finalArtifact.contentHash) {
    throw new Error(
      `extracted-from artifact ${extraction.artifact.sha256} is not the exported artifact ` +
        `${receipt.finalArtifact.contentHash}`,
    );
  }
  return {
    kind: "kinocut-extract-frame",
    artifactContentHash: receipt.finalArtifact.contentHash,
    artifactPath,
    fps: options.fps,
    frameIndex,
    timeSeconds: frame.timeSeconds,
    frameCount: extraction.artifact.frameCount,
    frameSha256: frame.sha256,
    framePath: frame.path,
    frameSizeBytes: frame.sizeBytes,
  };
}
