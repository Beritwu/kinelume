// M1-02 — locate the native frame-sequence artifacts a render produced.
//
// The adapter output carries content hashes only (AI-05/AI-18), so the on-disk
// layout of a frame sequence is renderer knowledge. This helper maps a
// `FramesAdapterOutput` to the `RenderedArtifact[]` the export orchestration
// consumes, using the SAME path policy the native adapter was built with:
//
//   <outputRoot>/frames-<start>-<end>/frame-<zero-padded>.png
//
// The orchestration re-hashes every path before export, so a mismatch is a hard
// failure, never a silent export.
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

import type { RenderStepArtifactLocator } from "@motion/core";

import { nativeFrameFileName } from "./native-engine.js";

/** The canonical sub-directory of one captured frame range. */
export function nativeRangeOutputDir(
  outputRoot: string,
  startFrame: number,
  endFrame: number,
): string {
  return join(outputRoot, `frames-${startFrame}-${endFrame}`);
}

/**
 * Build the artifact locator for a native adapter writing under `outputRoot`.
 *
 * The root is canonicalized when it exists so it matches the adapter's locked
 * (realpath) output directory.
 */
export function createNativeFrameLocator(outputRoot: string): RenderStepArtifactLocator {
  const root = existsSync(outputRoot) ? realpathSync(outputRoot) : resolve(outputRoot);
  return ({ output }) => {
    const dir = nativeRangeOutputDir(root, output.startFrame, output.endFrame);
    return output.frames.map((frame) => ({
      path: join(dir, nativeFrameFileName(frame.frame)),
      contentHash: frame.contentHash,
      format: frame.format,
    }));
  };
}
