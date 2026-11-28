// FP16-preview-delivery-separation — production preview wiring tests.
//
// Covers node doc §10 (Tests Required) / §11 (Acceptance Criteria) at the Core level, with
// no browser: the in-process session lifecycle, the non-deliverable class, the typed publish
// gate and the "closed session cannot be resumed" terminal gate.
//
//   * a preview outcome carries `reference_eligible=false` (§10);
//   * the publish gate refuses a preview artifact / preview outcome fail-closed (§10/§11);
//   * a closed preview session cannot be resumed (§6.5);
//   * a discarded preview session's artifact cannot be consumed (the contract's terminal
//     invalidation, exercised through the production driver).
import { describe, expect, it } from "vitest";
import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";

import {
  DEFAULT_PREVIEW_MODE,
  type AdapterOutput,
  type ContentHash,
  type PreviewMode,
} from "../renderer-adapter/index.js";
import {
  PREVIEW_ARTIFACT_CLASS,
  PreviewDeliveryError,
  PreviewSessionError,
  asPreviewOutput,
  assertPreviewNotDeliverable,
  runPreviewSession,
} from "./index.js";
import {
  activatePreviewSession,
  consumePreviewArtifact,
  discardPreviewSession,
} from "./contract.js";

const CONFIG: FrameClockConfig = { fps: 30, durationInFrames: 90, width: 320, height: 180 };
const ZERO_HASH = `sha256:${"0".repeat(64)}` as ContentHash;

function framesOutput(
  preview_mode: PreviewMode,
  diagnostics: readonly DiagnosticEnvelope[] = [],
): AdapterOutput {
  return {
    kind: "frames",
    rendererId: "remotion",
    rendererVersion: "4.0.533",
    preview_mode,
    reference_eligible: preview_mode !== "approximate_live",
    diagnostics,
    startFrame: 0,
    endFrame: 2,
    frames: [
      { frame: 0, contentHash: ZERO_HASH, format: "png", diagnostics: [] },
      { frame: 1, contentHash: ZERO_HASH, format: "png", diagnostics: [] },
    ],
  };
}

function run(preview_mode: PreviewMode = DEFAULT_PREVIEW_MODE) {
  return runPreviewSession({
    sessionId: "s1",
    projectId: "p1",
    config: CONFIG,
    seed: 7,
    preview_mode,
    output: framesOutput(preview_mode),
  });
}

describe("FP16 preview output class (§6/§10)", () => {
  it("forces reference_eligible=false on preview output", () => {
    const output = framesOutput("same_pipeline_lowq");
    expect(output.reference_eligible).toBe(true);
    expect(asPreviewOutput(output).reference_eligible).toBe(false);
  });

  it("records the preview output in the session with reference_eligible=false", () => {
    const result = run();
    expect(result.session.state).toBe("ended");
    expect(result.artifact.reference_eligible).toBe(false);
    expect(result.artifact.lifetime).toBe("session_scoped");
    expect(result.artifact.preview_mode).toBe(DEFAULT_PREVIEW_MODE);
  });
});

describe("FP16 never-published guarantee (§6.3/§10)", () => {
  it("refuses a preview-session artifact at the publish gate", () => {
    const { artifact } = run();
    let code: string | undefined;
    try {
      assertPreviewNotDeliverable(artifact);
    } catch (error) {
      code = (error as PreviewDeliveryError).code;
    }
    expect(code).toBe("PREVIEW_NOT_DELIVERABLE");
    expect(() => assertPreviewNotDeliverable(artifact)).toThrow(PreviewDeliveryError);
  });

  it("refuses a preview outcome (class=preview) at the publish gate", () => {
    expect(() => assertPreviewNotDeliverable({ class: PREVIEW_ARTIFACT_CLASS })).toThrow(
      PreviewDeliveryError,
    );
    expect(() => assertPreviewNotDeliverable({ preview: true })).toThrow(PreviewDeliveryError);
  });

  it("leaves a non-preview candidate to the delivery path's own checks", () => {
    expect(() => assertPreviewNotDeliverable(undefined)).not.toThrow();
    expect(() => assertPreviewNotDeliverable({ lifetime: "published" })).not.toThrow();
  });
});

describe("FP16 session wiring (§6.1/§6.5)", () => {
  it("closes the session as ended and refuses to resume it", () => {
    const { session } = run();
    expect(session.state).toBe("ended");
    expect(() => activatePreviewSession(session)).toThrow(PreviewSessionError);
  });

  it("consumes the artifact while the session is ended, and refuses it after discard", () => {
    const { session, artifact } = run();
    const output = framesOutput(DEFAULT_PREVIEW_MODE);
    expect(consumePreviewArtifact(session, artifact)).toEqual(asPreviewOutput(output));

    const discarded = discardPreviewSession(session);
    expect(() => consumePreviewArtifact(discarded, artifact)).toThrowError(
      expect.objectContaining({ code: "PREVIEW_SESSION_ARTIFACT_NOT_CONSUMABLE" }),
    );
  });

  it("refuses a render output whose preview_mode would switch the session path", () => {
    expect(() =>
      runPreviewSession({
        sessionId: "s1",
        projectId: "p1",
        config: CONFIG,
        seed: 7,
        preview_mode: DEFAULT_PREVIEW_MODE,
        output: framesOutput("approximate_live"),
      }),
    ).toThrow(PreviewSessionError);
  });
});
