// N05-06 Preview Session Contract — session-level semantics of `preview_mode`.
//
// Sources of truth:
//   - Node doc docs/construction/N05-rendering-export/N05-06-preview-session-contract.md
//     §6 (Required Changes), §7 (Allowed Files), §8 (Forbidden Changes), §9 (Interfaces),
//     §11 (Acceptance Criteria).
//   - docs/construction/ARCHITECTURE.md:
//       §2.1 AI-02  Core 单一真相 + 单写者：Project 状态为唯一持久真相，UI/Session 状态不持
//                   Project 真相。
//       §2.2 AI-06  统一帧契约：适配器带 `preview_mode` 与 `reference_eligible` 字段。
//       §2.3 AI-13  导出原子发布 + provenance receipt（成片导出路径独占）。
//       §2.4 AI-18  性能接口纪律：热预览/微调环路留在进程内；帧字节不经 Protobuf/JSON 消息边界。
//       §7-7        Verifier 只接受 `reference_eligible=true` 输入；P1–P3 参考比对在 v1 CORE 内成立。
//   - N05-01 frozen adapter contract `../renderer-adapter/contract.js`: this module EXTENDS the
//     already-frozen `preview_mode`/`reference_eligible` fields with session semantics and must
//     not conflict with, rename, or re-declare them (node §4/§12).
//   - N04 primitives are REUSED, never redefined (node §4/§8): frame addressing is the N04-01
//     `FrameClockConfig`; the seed type is N04-02's `SeededRandom["seed"]`; diagnostics are the
//     N04-04 `DiagnosticEnvelope`.
//
// This module fixes the CONTRACT ONLY (node §8/§9):
//   - it does NOT implement the N08 Gateway (no MCP tool surface, no UI View, no translation),
//   - it does NOT implement the N06 Verifier reference-eligibility algorithm (only the callable
//     interface signature is frozen here; the P1–P3 comparison belongs to N06),
//   - it does NOT generate an N05-05 provenance receipt and defines no final-publish path,
//   - it defines no API that would require frame bytes to cross a JSON-RPC/Protobuf message
//     boundary (AI-18): every session output is an in-process reference to an N05-01
//     content-addressed `AdapterOutput`.
//
// FIX-01-R3 (this revision): the public `PreviewSessionArtifact` no longer carries the raw
// `AdapterOutput`. A JavaScript object reference cannot be revoked once handed out, so exposing
// the output let a consumer capture `session.artifacts[0]` before `discardPreviewSession` and
// keep reading the same object afterwards, bypassing the `discarded` terminal gate (R2 FAIL). The
// artifact is now an opaque handle; the raw output lives in a module-private sidecar keyed by an
// unforgeable per-artifact capability token and is reachable ONLY through
// {@link consumePreviewArtifact}, which validates the current logical session identity (see
// {@link isPreviewSessionConsumable}).

import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import {
  validateFrameClockConfig,
  type FrameClockConfig,
} from "@motion/browser-runtime/frame-clock";

import {
  DEFAULT_PREVIEW_MODE,
  PREVIEW_MODES,
  type AdapterOutput,
  type AdapterSeed,
  type PreviewMode,
} from "../renderer-adapter/index.js";

/** Stable error codes for the preview session contract. */
export type PreviewSessionErrorCode =
  | "PREVIEW_SESSION_INVALID_MODE"
  | "PREVIEW_SESSION_INVALID_STATE"
  | "PREVIEW_SESSION_MODE_MISMATCH"
  | "PREVIEW_SESSION_ARTIFACT_NOT_CONSUMABLE"
  | "PREVIEW_SESSION_REVISION_VIOLATION";

/** Structured error raised on a preview-session contract violation. */
export class PreviewSessionError extends Error {
  readonly code: PreviewSessionErrorCode;

  constructor(code: PreviewSessionErrorCode, message: string) {
    super(message);
    this.name = "PreviewSessionError";
    this.code = code;
  }
}

/** True when `value` is one of the frozen N05-01 {@link PREVIEW_MODES}. */
export function isPreviewModeValue(value: unknown): value is PreviewMode {
  return PREVIEW_MODES.includes(value as PreviewMode);
}

/**
 * Preview session lifecycle states (node §6.1: 开始 / 活跃 / 结束 / 丢弃).
 *
 * - `created`   开始：session constructed by {@link startPreviewSession}; no render yet.
 * - `active`    活跃：may accept render calls; artifacts live and are reference-eligible.
 * - `ended`     结束：no further render calls; artifacts survive but are marked discardable.
 * - `discarded` 丢弃：terminal; the temporary artifacts must not be consumed.
 */
export const PREVIEW_SESSION_STATES = ["created", "active", "ended", "discarded"] as const;

/** Compile-time union derived from {@link PREVIEW_SESSION_STATES}. */
export type PreviewSessionState = (typeof PREVIEW_SESSION_STATES)[number];

/**
 * The two rendering paths the session contract distinguishes (node §6.2).
 *
 * `preview` is everything rendered inside a {@link PreviewSession}; `final_export` is the
 * out-of-session成片 export path owned by N05-05. The N05-01 `preview_mode` field is an enum
 * (`same_pipeline_lowq`/`same_backend_lowres`/`approximate_live`), so "final" is NOT a new enum
 * value: it is the absence of a preview session. This keeps the session contract additive and
 * non-conflicting with the frozen adapter interface.
 */
export const RENDER_PATHS = ["preview", "final_export"] as const;

/** Compile-time union derived from {@link RENDER_PATHS}. */
export type RenderPath = (typeof RENDER_PATHS)[number];

/**
 * Contract-level behavior differences between the preview and final-export paths (node §6.2).
 *
 * The contract only DECLARES that the paths may differ; it fixes no concrete quality/speed
 * parameters — those are each Renderer adapter's implementation detail. `frameTransport` is
 * pinned to `in_process_reference` to encode AI-18: no API in this contract may require frame
 * bytes over a message boundary.
 */
export interface RenderPathBehavior {
  readonly path: RenderPath;
  /** Preview artifacts are session-scoped and discardable; final export artifacts are published atomically (N05-05). */
  readonly artifactLifetime: "session_scoped" | "published";
  /** Preview does NOT generate an AI-13 provenance receipt; the final-export path does. */
  readonly producesProvenanceReceipt: boolean;
  /** Preview records only lightweight N04-04 diagnostics (never a receipt). */
  readonly recordsLightweightDiagnostics: true;
  /** Contract allows — but does not mandate — different quality/speed between the paths. */
  readonly qualityOrSpeedMayDiffer: boolean;
  /** AI-18: frame data stays in-process by reference on both paths. */
  readonly frameTransport: "in_process_reference";
}

/** The frozen behavior of each {@link RenderPath} (node §6.2). */
const RENDER_PATH_BEHAVIOR: Readonly<Record<RenderPath, RenderPathBehavior>> = {
  preview: {
    path: "preview",
    artifactLifetime: "session_scoped",
    producesProvenanceReceipt: false,
    recordsLightweightDiagnostics: true,
    qualityOrSpeedMayDiffer: true,
    frameTransport: "in_process_reference",
  },
  final_export: {
    path: "final_export",
    artifactLifetime: "published",
    producesProvenanceReceipt: true,
    recordsLightweightDiagnostics: true,
    qualityOrSpeedMayDiffer: false,
    frameTransport: "in_process_reference",
  },
};

/** Return the frozen behavior for a {@link RenderPath}. */
export function behaviorForRenderPath(path: RenderPath): RenderPathBehavior {
  return RENDER_PATH_BEHAVIOR[path];
}

/**
 * AI-02 invariant (node §6.5): preview-session state transitions NEVER create a Project
 * revision. Session state (cursor frame, preview params) is the N08 UPS "S" layer and holds no
 * Project truth. Exposed as a literal so a consumer/test can assert the policy without touching
 * the N02 write channel.
 */
export const PREVIEW_SESSION_PRODUCES_PROJECT_REVISION = false as const;

/**
 * Node §6.1: preview artifacts never enter the final-artifact/provenance-receipt chain. They are
 * session-scoped and may be consumed by the Verifier only as `reference_eligible` inputs.
 */
export const PREVIEW_ARTIFACT_ENTERS_FINAL_CHAIN = false as const;

/** Inputs for {@link startPreviewSession} (node §6.1/§9). */
export interface StartPreviewSessionInput {
  /** Stable session identity (Session-layer state, not a Project id). */
  readonly sessionId: string;
  /** The Project whose shots/frames this preview session reads; never written by the session. */
  readonly projectId: string;
  /** N04-01 frame addressing, reused verbatim (validated on start). */
  readonly config: FrameClockConfig;
  /** N04-02 seed, reused verbatim; required so preview renders stay reproducible. */
  readonly seed: AdapterSeed;
  /** Session-fixed AI-06 preview mode; defaults to {@link DEFAULT_PREVIEW_MODE}. */
  readonly preview_mode?: PreviewMode;
}

/**
 * One session-scoped preview artifact: an OPAQUE handle, never the raw N05-01 `AdapterOutput`.
 *
 * FIX-01-R3: an earlier revision exposed `output: AdapterOutput` directly. Because a JavaScript
 * object reference cannot be revoked once handed out, a consumer could capture
 * `session.artifacts[0]` before `discardPreviewSession` and keep reading the same raw output
 * object afterwards, bypassing the `discarded` terminal gate. The public artifact therefore
 * carries only opaque, non-secret metadata plus an `artifactId`. The raw output is held
 * out-of-band in a module-private sidecar keyed by an unforgeable per-artifact capability token,
 * and only {@link consumePreviewArtifact} can resolve it, after validating the current logical
 * session identity.
 *
 * `preview_mode` always equals the owning session's fixed mode (node §6.1 consistency
 * constraint), and `lifetime` is always `session_scoped` so it is never confused with an N05-05
 * published export artifact.
 */
export interface PreviewSessionArtifact {
  readonly sessionId: string;
  /** Opaque, unique handle id; carries no frame bytes and no output reference. */
  readonly artifactId: string;
  /** Always equals the owning session's `preview_mode`. */
  readonly preview_mode: PreviewMode;
  /** The output's own AI-06 flag, restated for the session layer (not recomputed here). */
  readonly reference_eligible: boolean;
  /** Session-scoped, never published into the final-artifact chain. */
  readonly lifetime: "session_scoped";
  /** True once the session is `ended`/`discarded`. */
  readonly discardable: boolean;
}

/**
 * Unforgeable capability token that keys the out-of-band artifact-output sidecar.
 *
 * It is a module-private `unique symbol`: it never appears in `Object.keys`, `JSON.stringify`, or
 * the public `PreviewSessionArtifact` type, so a consumer cannot fabricate a resolvable handle.
 * Object spread copies symbol-keyed properties, so the token survives the immutable
 * `active → ended` snapshot re-map.
 */
const ARTIFACT_TOKEN: unique symbol = Symbol("motion.previewSession.artifactToken");

/**
 * Same idea as {@link ARTIFACT_TOKEN}, but for the session identity. It is shared by every
 * immutable snapshot of one logical session (the spreads in the lifecycle transitions copy it),
 * which is what lets {@link discardPreviewSession} invalidate an entire logical session rather
 * than only the returned value.
 */
const SESSION_TOKEN: unique symbol = Symbol("motion.previewSession.sessionToken");

interface TokenizedArtifact {
  readonly [ARTIFACT_TOKEN]: object;
}

interface TokenizedSession {
  readonly [SESSION_TOKEN]: object;
}

/** Per-artifact sidecar entry: the raw output plus the owning logical session's identity token. */
interface ArtifactSidecarRecord {
  readonly sessionToken: object;
  readonly output: AdapterOutput;
}

/**
 * Out-of-band store for the raw outputs. Keyed by an unforgeable token via `WeakMap`, so the
 * public handle never holds the raw output and the entry becomes collectable once the handle is
 * dropped.
 */
const artifactOutputs = new WeakMap<object, ArtifactSidecarRecord>();

/**
 * Logical sessions that have been discarded, keyed by their identity token (not by a snapshot
 * object). This is what closes the immutable-snapshot bypass: a consumer that retained a
 * pre-discard snapshot still cannot consume through it, because the shared token was marked.
 */
const discardedSessionTokens = new WeakSet<object>();

/** Monotonic, collision-free artifact handle ids (opaque; carry no output). */
let artifactSequence = 0;

function nextArtifactId(): string {
  artifactSequence += 1;
  return `preview-artifact-${artifactSequence}`;
}

function artifactTokenOf(artifact: PreviewSessionArtifact): object | undefined {
  return (artifact as Partial<TokenizedArtifact>)[ARTIFACT_TOKEN];
}

function sessionTokenOf(session: PreviewSession): object | undefined {
  return (session as Partial<TokenizedSession>)[SESSION_TOKEN];
}

/** Narrowing helper for {@link PreviewSessionArtifact}. */
export function isPreviewSessionArtifact(value: unknown): value is PreviewSessionArtifact {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.sessionId === "string" &&
    typeof candidate.artifactId === "string" &&
    isPreviewModeValue(candidate.preview_mode) &&
    typeof candidate.reference_eligible === "boolean" &&
    candidate.lifetime === "session_scoped" &&
    typeof candidate.discardable === "boolean" &&
    !("output" in candidate)
  );
}

/**
 * A preview session (node §6.1/§9).
 *
 * This is the Core-side "S" (Session) contract N08-03 ups-state-model consumes. It reuses the
 * N04 frame/seed primitives and the N05-01 `preview_mode` enum; it adds NO Project-revision
 * semantics (AI-02).
 */
export interface PreviewSession {
  readonly sessionId: string;
  readonly projectId: string;
  /** Session-fixed AI-06 preview mode; every render inside the session inherits it. */
  readonly preview_mode: PreviewMode;
  /** N04-01 frame addressing (reused). */
  readonly config: FrameClockConfig;
  /** N04-02 seed (reused). */
  readonly seed: AdapterSeed;
  readonly state: PreviewSessionState;
  /** Current preview cursor frame (Session state, not Project state). */
  readonly cursorFrame: number;
  /** Opaque preview-only parameter overrides (Session state, not Project state). */
  readonly previewParams: Readonly<Record<string, unknown>>;
  /** Session-scoped artifact handles in creation order; resolved only via {@link consumePreviewArtifact}. */
  readonly artifacts: readonly PreviewSessionArtifact[];
  /** Lightweight N04-04 diagnostics accumulated in the session. */
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

function assertActive(session: PreviewSession, action: string): void {
  if (session.state !== "active") {
    throw new PreviewSessionError(
      "PREVIEW_SESSION_INVALID_STATE",
      `${action} requires an active preview session, received ${session.state}`,
    );
  }
}

/**
 * 开始：create a preview session in the `created` state (node §6.1).
 *
 * The `preview_mode` is validated against the frozen N05-01 enum and fixed for the session's
 * lifetime; `config` is validated with the reused N04-01 `validateFrameClockConfig`.
 *
 * @throws {PreviewSessionError} code `PREVIEW_SESSION_INVALID_MODE` for a non-preview mode
 *   (e.g. a boolean `preview_mode=false`, which does not exist in the frozen enum).
 */
export function startPreviewSession(input: StartPreviewSessionInput): PreviewSession {
  const requested = input.preview_mode ?? DEFAULT_PREVIEW_MODE;
  if (!isPreviewModeValue(requested)) {
    throw new PreviewSessionError(
      "PREVIEW_SESSION_INVALID_MODE",
      `preview_mode must be one of ${PREVIEW_MODES.join(", ")}, received ${String(input.preview_mode)}`,
    );
  }
  const preview_mode: PreviewMode = requested;
  validateFrameClockConfig(input.config);
  const session: TokenizedSession & PreviewSession = {
    sessionId: input.sessionId,
    projectId: input.projectId,
    preview_mode,
    config: input.config,
    seed: input.seed,
    state: "created",
    cursorFrame: 0,
    previewParams: {},
    artifacts: [],
    diagnostics: [],
    [SESSION_TOKEN]: {},
  };
  return session;
}

/** 活跃：move a `created` session to `active` so it may accept render calls (node §6.1). */
export function activatePreviewSession(session: PreviewSession): PreviewSession {
  if (session.state !== "created") {
    throw new PreviewSessionError(
      "PREVIEW_SESSION_INVALID_STATE",
      `activatePreviewSession requires a created session, received ${session.state}`,
    );
  }
  return { ...session, state: "active" };
}

/**
 * Record one render output into an active session (node §6.1/§11.1).
 *
 * Enforces the session-level consistency constraint: `output.preview_mode` MUST equal the
 * session's fixed `preview_mode`, so a session can never silently switch to the成片 export path
 * mid-flight. The output is stored out-of-band in the module-private sidecar and the session
 * receives only an opaque {@link PreviewSessionArtifact} handle — the raw output is never
 * re-exposed on the public artifact (FIX-01-R3). Only lightweight N04-04 diagnostics are
 * accumulated — no provenance receipt is produced (node §6.2, AI-13).
 *
 * @throws {PreviewSessionError} `PREVIEW_SESSION_INVALID_STATE` when not active, or
 *   `PREVIEW_SESSION_MODE_MISMATCH` when the output's preview mode differs from the session's.
 */
export function recordPreviewRender(
  session: PreviewSession,
  output: AdapterOutput,
): PreviewSession {
  assertActive(session, "recordPreviewRender");
  if (output.preview_mode !== session.preview_mode) {
    throw new PreviewSessionError(
      "PREVIEW_SESSION_MODE_MISMATCH",
      `render output preview_mode ${output.preview_mode} does not match session preview_mode ${session.preview_mode}`,
    );
  }
  const sessionToken = sessionTokenOf(session);
  const outputToken: object = {};
  if (sessionToken !== undefined) {
    artifactOutputs.set(outputToken, { sessionToken, output });
  }
  const artifact: PreviewSessionArtifact & TokenizedArtifact = {
    sessionId: session.sessionId,
    artifactId: nextArtifactId(),
    preview_mode: session.preview_mode,
    reference_eligible: output.reference_eligible,
    lifetime: "session_scoped",
    discardable: false,
    [ARTIFACT_TOKEN]: outputToken,
  };
  return {
    ...session,
    artifacts: [...session.artifacts, artifact],
    diagnostics: [...session.diagnostics, ...output.diagnostics],
  };
}

/**
 * Switch the preview cursor frame (node §11.2).
 *
 * This is a pure Session-state transition; it returns a new session and never writes Project
 * state (AI-02).
 */
export function seekPreviewSession(session: PreviewSession, frame: number): PreviewSession {
  assertActive(session, "seekPreviewSession");
  return { ...session, cursorFrame: frame };
}

/**
 * Adjust preview-only parameters (node §11.2).
 *
 * Pure Session-state transition; never produces a Project revision (AI-02).
 */
export function updatePreviewSessionParams(
  session: PreviewSession,
  patch: Readonly<Record<string, unknown>>,
): PreviewSession {
  assertActive(session, "updatePreviewSessionParams");
  return { ...session, previewParams: { ...session.previewParams, ...patch } };
}

/**
 * 结束：end an active/created session (node §6.1/§11.5).
 *
 * All artifacts are marked `discardable` (their session-scoped lifetime is declared). They may
 * still be read as `reference_eligible` inputs (through {@link consumePreviewArtifact}), but they
 * never enter the final-artifact chain. The re-map preserves each artifact's out-of-band
 * capability token (object spread copies symbol keys), so an `ended` handle is still resolvable.
 */
export function endPreviewSession(session: PreviewSession): PreviewSession {
  if (session.state !== "active" && session.state !== "created") {
    throw new PreviewSessionError(
      "PREVIEW_SESSION_INVALID_STATE",
      `endPreviewSession requires an active or created session, received ${session.state}`,
    );
  }
  return {
    ...session,
    state: "ended",
    artifacts: session.artifacts.map((artifact) => ({ ...artifact, discardable: true })),
  };
}

/**
 * 丢弃：release a session's temporary artifacts (terminal; node §6.1).
 *
 * FIX-01-R3 closes both leak paths the R2 candidate left open:
 *   1. the raw output is deleted from the out-of-band sidecar, so no public handle can resolve it
 *      afterwards; and
 *   2. the logical session identity token is marked in {@link discardedSessionTokens}, so even a
 *      pre-discard session snapshot retained by a consumer cannot be used to consume a handle.
 *
 * The returned snapshot no longer exposes any artifact. This remains a LOGICAL invalidation at
 * the API boundary; it makes no claim that a raw `AdapterOutput` a caller already held before
 * discard is physically revoked (JavaScript object references cannot be revoked).
 */
export function discardPreviewSession(session: PreviewSession): PreviewSession {
  if (session.state !== "ended") {
    throw new PreviewSessionError(
      "PREVIEW_SESSION_INVALID_STATE",
      `discardPreviewSession requires an ended session, received ${session.state}`,
    );
  }
  const sessionToken = sessionTokenOf(session);
  if (sessionToken !== undefined) {
    discardedSessionTokens.add(sessionToken);
  }
  for (const artifact of session.artifacts) {
    const artifactToken = artifactTokenOf(artifact);
    if (artifactToken !== undefined) {
      artifactOutputs.delete(artifactToken);
    }
  }
  return {
    ...session,
    state: "discarded",
    artifacts: [],
  };
}

/**
 * Session-level consumability gate (FIX-01-R3, node §6.1).
 *
 * Returns `false` once the logical session has been discarded — including when queried through a
 * pre-discard snapshot, because the shared session identity token was marked by
 * {@link discardPreviewSession}. This is a NECESSARY but not SUFFICIENT pre-check:
 * {@link consumePreviewArtifact} additionally verifies artifact ownership and that the artifact's
 * out-of-band output has not been released.
 */
export function isPreviewSessionConsumable(session: PreviewSession): boolean {
  if (session.state === "discarded") {
    return false;
  }
  const sessionToken = sessionTokenOf(session);
  return sessionToken !== undefined && !discardedSessionTokens.has(sessionToken);
}

/**
 * Controlled artifact-consumption entry point (FIX-01-R3, node §6.1).
 *
 * The ONLY public path that yields a raw N05-01 `AdapterOutput`. It resolves the handle through
 * the module-private sidecar only when the current logical session is consumable, the handle is
 * owned by that session, and the sidecar entry still exists. A `discarded` logical session
 * therefore rejects consumption even for a handle (or session snapshot) captured before discard.
 *
 * @throws {PreviewSessionError} code `PREVIEW_SESSION_ARTIFACT_NOT_CONSUMABLE` when the logical
 *   session is discarded, when the artifact is not owned by the session, or when the artifact's
 *   output has been released.
 */
export function consumePreviewArtifact(
  session: PreviewSession,
  artifact: PreviewSessionArtifact,
): AdapterOutput {
  const sessionToken = sessionTokenOf(session);
  if (
    session.state === "discarded" ||
    sessionToken === undefined ||
    discardedSessionTokens.has(sessionToken)
  ) {
    throw new PreviewSessionError(
      "PREVIEW_SESSION_ARTIFACT_NOT_CONSUMABLE",
      `preview session ${session.sessionId} is discarded; its artifacts must not be consumed`,
    );
  }
  if (!session.artifacts.some((candidate) => candidate.artifactId === artifact.artifactId)) {
    throw new PreviewSessionError(
      "PREVIEW_SESSION_ARTIFACT_NOT_CONSUMABLE",
      `artifact ${artifact.artifactId} does not belong to preview session ${session.sessionId}`,
    );
  }
  const artifactToken = artifactTokenOf(artifact);
  const record = artifactToken === undefined ? undefined : artifactOutputs.get(artifactToken);
  if (record === undefined || record.sessionToken !== sessionToken) {
    throw new PreviewSessionError(
      "PREVIEW_SESSION_ARTIFACT_NOT_CONSUMABLE",
      `artifact ${artifact.artifactId} of preview session ${session.sessionId} has been released`,
    );
  }
  return record.output;
}

/**
 * Session-layer `reference_eligible` judgment interface (node §6.3/§9).
 *
 * This is the SIGNATURE ONLY: given an N05-01 `AdapterOutput`, decide whether the N06 Verifier
 * may consume it as a P1–P3 reference input (ARCHITECTURE.md §7-7). This module ships NO
 * algorithm — the concrete P1–P3 comparison is owned by N06. Freezing the callable shape lets
 * N08 wire an N06 judge into the session without N05-06 reaching into N06's scope.
 */
export type ReferenceEligibilityJudge = (output: AdapterOutput) => boolean;

/**
 * Node §9 names this judgment interface exactly `isReferenceEligible(output): boolean`. The
 * exact-name alias is frozen here as TYPE-ONLY for traceability; N06 supplies the
 * implementation, this module never does.
 */
export type isReferenceEligible = ReferenceEligibilityJudge;

/**
 * Invoke a {@link ReferenceEligibilityJudge} through the frozen interface shape.
 *
 * This is a pure pass-through: it introduces no eligibility logic and makes no determination of
 * its own, so a mock judge is sufficient to prove the contract is callable (node §11.3).
 */
export function evaluateReferenceEligibility(
  judge: ReferenceEligibilityJudge,
  output: AdapterOutput,
): boolean {
  return judge(output);
}
