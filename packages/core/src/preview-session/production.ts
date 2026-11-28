// FP16-preview-delivery-separation — production wiring of the N05-06 preview session.
//
// Sources of truth:
//   - Node doc docs/construction/VM-FACTORY-001/FP16-preview-delivery-separation.md
//     §6 (Required Changes), §7 (Allowed Files), §8 (Forbidden Changes), §9 (Interfaces),
//     §10 (Tests Required), §11 (Acceptance Criteria), §14 (Construction Record).
//   - ACR-FACTORY-FP16-001 (APPROVED 2026-10-12) §6 items 1–5 (preview path as a separate
//     in-process session; delivery unchanged; never-published guarantee; tool surface
//     unchanged; session wiring).
//   - docs/construction/ARCHITECTURE.md §2.2 AI-06 (adapter `preview_mode` /
//     `reference_eligible`), §2.3 AI-13 (atomic export + provenance receipt is the
//     delivery path), §2.4 AI-18 (hot preview loops stay in-process; frame bytes never
//     cross a JSON/Protobuf boundary).
//
// The N05-06 contract (`./contract.js`) is the FROZEN session seam this module wires into
// production; it is NOT modified. This module adds only the PRODUCTION-side policy the
// contract deliberately leaves open:
//
//   1. {@link asPreviewOutput} — the FP16 output class: a preview render is never
//      `reference_eligible` (node §6 "Keep `reference_eligible` false for preview output";
//      §10 "a preview carries `reference_eligible=false`"). The frozen
//      `referenceEligibleFor(preview_mode)` remains the adapter's default and is untouched;
//      the preview PRODUCTION path deliberately declares its output non-reference so a
//      cheap throwaway preview can never be offered to the QA/Verifier reference path.
//   2. {@link runPreviewSession} — drives the frozen lifecycle (created → active → record →
//      ended) in one in-process call and returns the session + its opaque artifact handle.
//      The caller owns the terminal `discard`.
//   3. {@link assertPreviewNotDeliverable} — the typed publish gate (node §9): a
//      preview-classed candidate handed to a delivery/publication path fails closed with
//      `PREVIEW_NOT_DELIVERABLE`.
//
// Boundary (ARCHITECTURE.md §9, N01-06 rule B): this module imports only N04/N05 Core
// contracts. It never imports a concrete renderer/export package, never spawns a process
// (I-13) and never imports the Project Store (the preview session holds no Project truth,
// AI-02).
import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";

import {
  DEFAULT_PREVIEW_MODE,
  type AdapterOutput,
  type AdapterSeed,
  type PreviewMode,
} from "../renderer-adapter/index.js";
import type {
  CapabilityRendererOverride,
  RendererRequirement,
} from "../renderer-selection/index.js";
import {
  PreviewSessionError,
  activatePreviewSession,
  endPreviewSession,
  isPreviewSessionArtifact,
  recordPreviewRender,
  startPreviewSession,
  type PreviewSession,
  type PreviewSessionArtifact,
} from "./contract.js";

/**
 * The explicit non-deliverable artifact class every preview path stamps on its output
 * (node §6: "Mark preview artifacts with an explicit non-deliverable class").
 */
export const PREVIEW_ARTIFACT_CLASS = "preview" as const;

/** One member of the preview artifact class vocabulary (currently exactly one). */
export type PreviewArtifactClass = typeof PREVIEW_ARTIFACT_CLASS;

/** Stable error codes emitted by the FP16 preview production path. */
export type PreviewErrorCode =
  | "PREVIEW_NOT_DELIVERABLE"
  | "PREVIEW_RENDER_UNAVAILABLE"
  | "PREVIEW_RENDER_FAILED"
  | "PREVIEW_RENDER_NO_ARTIFACT";

/**
 * Structured error raised when a preview artifact is offered to a delivery path.
 *
 * This is the typed `PREVIEW_NOT_DELIVERABLE` refusal of node §9; a caller (e.g. a future
 * FP18 workbench "publish" action) that attempts to publish or receipt preview output fails
 * closed here instead of producing a delivery.
 */
export class PreviewDeliveryError extends Error {
  readonly code: PreviewErrorCode;

  constructor(code: PreviewErrorCode, message: string) {
    super(message);
    this.name = "PreviewDeliveryError";
    this.code = code;
  }
}

/**
 * A candidate offered to the publish gate. A `PreviewSessionArtifact` carries
 * `lifetime: "session_scoped"`; a preview outcome carries `class: "preview"` and
 * `preview: true`. Any of these marks the candidate as non-deliverable.
 */
export interface PreviewDeliveryCandidate {
  readonly lifetime?: string;
  readonly class?: string;
  readonly preview?: boolean;
}

/**
 * The publish/delivery gate (node §9/§6.3): preview output can never be published or
 * receipted as a delivery. Throws the typed {@link PreviewDeliveryError}
 * (`PREVIEW_NOT_DELIVERABLE`) for a preview-classed candidate; a non-preview candidate is
 * left to the delivery path's own checks.
 *
 * This is a code-level enforcement point, not a comment: the delivery path can call it
 * before committing, and the FP16 negative tests prove a preview artifact and a preview
 * outcome are both refused.
 */
export function assertPreviewNotDeliverable(
  candidate: PreviewDeliveryCandidate | null | undefined,
): void {
  if (candidate === null || candidate === undefined) {
    return;
  }
  const isPreview =
    candidate.lifetime === "session_scoped" ||
    candidate.class === PREVIEW_ARTIFACT_CLASS ||
    candidate.preview === true;
  if (isPreview) {
    throw new PreviewDeliveryError(
      "PREVIEW_NOT_DELIVERABLE",
      "a preview artifact is session-scoped and cannot be published, receipted or recorded " +
        "as a delivery; run a real export (render mode=\"export\") to produce a delivery",
    );
  }
}

/**
 * Stamp the FP16 preview class on an adapter output: a preview render is never
 * `reference_eligible`, regardless of the adapter's own `preview_mode`-derived default
 * (node §6/§10). The `preview_mode` field is preserved so the N05-06 consistency check
 * (`recordPreviewRender`) still holds.
 */
export function asPreviewOutput(output: AdapterOutput): AdapterOutput {
  return { ...output, reference_eligible: false };
}

/** Inputs for {@link runPreviewSession}. */
export interface PreviewSessionRunInput {
  /** Stable session identity (Session-layer state, not a Project id). */
  readonly sessionId: string;
  /** The Project whose shot this preview reads; never written by the session. */
  readonly projectId: string;
  /** N04-01 frame addressing (reused, validated by the contract on start). */
  readonly config: FrameClockConfig;
  /** N04-02 seed (reused) so preview renders stay reproducible. */
  readonly seed: AdapterSeed;
  /** Session-fixed AI-06 preview mode; defaults to {@link DEFAULT_PREVIEW_MODE}. */
  readonly preview_mode?: PreviewMode;
  /** The in-process adapter output the production preview render produced. */
  readonly output: AdapterOutput;
}

/**
 * The result of one in-process preview render driven through the frozen session contract.
 *
 * `session` is in the `ended` terminal-ish state: no further render is accepted and its
 * artifacts are marked discardable. The caller that owns the ephemeral frame directory
 * calls `discardPreviewSession` as its terminal step.
 */
export interface PreviewSessionRunResult {
  /** The ended preview session (created → active → recorded → ended in one call). */
  readonly session: PreviewSession;
  /** The opaque artifact handle of this render (never the raw output). */
  readonly artifact: PreviewSessionArtifact;
  /** The lightweight N04-04 diagnostics the contract accumulated (never a receipt). */
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/**
 * Drive one preview render through the frozen N05-06 lifecycle and return the ended session
 * plus its artifact handle.
 *
 * This is the production wiring of the contract (node §6.1): a preview session is created,
 * used and closed in the one command-flow call that requested the preview. The session is
 * left `ended`; activating it again (a "resume") is refused by the contract with
 * `PREVIEW_SESSION_INVALID_STATE` — a closed preview session cannot be resumed.
 *
 * @throws {PreviewSessionError} when a render is recorded on a non-active session or the
 *   output's `preview_mode` would switch the session path.
 */
export function runPreviewSession(input: PreviewSessionRunInput): PreviewSessionRunResult {
  const preview_mode = input.preview_mode ?? DEFAULT_PREVIEW_MODE;
  const created = startPreviewSession({
    sessionId: input.sessionId,
    projectId: input.projectId,
    config: input.config,
    seed: input.seed,
    preview_mode,
  });
  const active = activatePreviewSession(created);
  const recorded = recordPreviewRender(active, asPreviewOutput(input.output));
  const ended = endPreviewSession(recorded);
  const artifact = ended.artifacts[ended.artifacts.length - 1];
  if (artifact === undefined || !isPreviewSessionArtifact(artifact)) {
    throw new PreviewSessionError(
      "PREVIEW_SESSION_INVALID_STATE",
      `preview session ${input.sessionId} recorded no consumable artifact`,
    );
  }
  return { session: ended, artifact, diagnostics: recorded.diagnostics };
}

/**
 * The injected production preview render seam.
 *
 * The composition root supplies the concrete implementation (real Remotion adapter +
 * ephemeral output directory); `@motion/core` stays free of concrete renderer imports
 * (ARCHITECTURE.md §9 rule B). The port renders frames in-process into an ephemeral
 * directory and returns the adapter output; it performs NO export, NO receipt and NO
 * content-addressed delivery write (node §6.1/§6.3).
 */
export interface PreviewRenderRequest {
  readonly projectId: string;
  readonly shotId: string;
  /** The revision the preview is anchored to (used to reject a stale preview). */
  readonly revisionId: string;
  /** The preview session driving this render. */
  readonly sessionId: string;
  /** The declared renderer document identity (resolved by the port through FP02). */
  readonly declaredDocument: {
    readonly ref: string;
    readonly kind: string;
  };
  /** N04-01 frame addressing derived from the project composition and the Shot duration. */
  readonly config: FrameClockConfig;
  /** N04-02 seed (the project seed; a numeric seed keeps preview renders reproducible). */
  readonly seed: number;
  readonly durationInFrames: number;
  /** The session-fixed AI-06 preview mode. */
  readonly preview_mode: PreviewMode;
  /** N05-03 selection requirement (Core computes it; the port never guesses). */
  readonly requirement: RendererRequirement;
  /** Optional Capability override passed to N05-03 selection. */
  readonly capabilityOverride?: CapabilityRendererOverride;
  /**
   * FP18-mcp-app-workbench-ui: the resolved capability-effect input props of the
   * Shot's persisted invocations, computed by the caller (Core Agent Facade) exactly
   * as the delivery path already does through the FP07 effect seam. A preview that
   * shows the CURRENT revision's adjusted parameters must forward the same props the
   * delivery path would; when the Shot declares no invocation the field is absent and
   * the preview is byte-identical to the pre-FP18 preview (additive, no new channel).
   * AI-18 is preserved: only normalized props cross this in-process seam, never raw
   * frame bytes.
   */
  readonly effectInputProps?: Readonly<Record<string, unknown>>;
}

/** The production preview render result. */
export interface PreviewRenderResult {
  /** The real in-process adapter output (kind `frames`; content hashes only, AI-18). */
  readonly output: AdapterOutput;
  /** The ephemeral directory holding the preview frames; the caller MUST remove it. */
  readonly workDirectory: string;
}

/** The injected preview render port (see {@link PreviewRenderRequest}). */
export type PreviewRenderPort = (request: PreviewRenderRequest) => Promise<PreviewRenderResult>;

/** One preview frame reference in a {@link PreviewSuccess} (content hash only, AI-18). */
export interface PreviewFrame {
  readonly frame: number;
  readonly contentHash: string;
  readonly format: string;
}

/** A successful preview: frames produced in-process, never a delivery. */
export interface PreviewSuccess {
  readonly ok: true;
  /** Discriminates a preview result from an N05-05 `ExportSuccess` (which carries `receipt`). */
  readonly mode: "preview";
  readonly preview: true;
  /** The explicit non-deliverable class this output carries. */
  readonly artifactClass: PreviewArtifactClass;
  readonly shotId: string;
  readonly sessionId: string;
  /** The revision this preview is anchored to (a stale preview is keyed out by this). */
  readonly revisionId: string;
  readonly preview_mode: PreviewMode;
  /** Node §6/§10: preview output is never reference-eligible. */
  readonly reference_eligible: false;
  readonly frameCount: number;
  readonly frames: readonly PreviewFrame[];
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** A failed preview: no delivery side effect, diagnostics for troubleshooting. */
export interface PreviewFailure {
  readonly ok: false;
  readonly mode: "preview";
  readonly stage: "validate" | "render" | "preview";
  /** Stable machine-readable reason code (`PREVIEW_*`, a session code, or a render code). */
  readonly reason: string;
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** Discriminated preview outcome (the `render` tool's preview-mode result). */
export type PreviewOutcome = PreviewSuccess | PreviewFailure;
