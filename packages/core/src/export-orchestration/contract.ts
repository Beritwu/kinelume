// N05-05 Atomic Export + Provenance Receipt — frozen contracts.
//
// Sources of truth:
//   - docs/construction/ARCHITECTURE.md §2.3 AI-13 (导出原子发布 + provenance
//     receipt，kinocut 范式) and AI-12 (血缘边记录数据模型：资产→shot→render→
//     composition→final).
//   - docs/construction/ARCHITECTURE.md §7-4 (the renderer that ACTUALLY executed,
//     a fallback hit included, must be recorded in provenance).
//   - Node doc docs/construction/N05-rendering-export/N05-05-atomic-export-provenance-receipt.md
//     §6/§7/§8/§9/§10/§11.
//
// Boundary note (ARCHITECTURE.md §9, N01-06 rule B): `@motion/core` must NOT
// import a concrete renderer/export package. This module therefore defines its
// OWN structural mirror of the N05-04 `exportViaKinocut` seam (`ExportInvoker`
// + the receipt-ready result shape) instead of importing `@motion/export-ffmpeg`.
// The real `exportViaKinocut` satisfies `ExportInvoker` structurally and is
// injected by the caller; the orchestration itself never builds an FFmpeg
// command or filtergraph (I-13).
//
// Scope note (node §8): this module performs no Derived render cache lookup
// (ARCHITECTURE.md §8 DEFER) and no second renderer routing decision. Renderer
// choice belongs to N05-03; here it is only consumed and recorded faithfully.

import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import type { CaptionSidecarFormat, CaptionTrack } from "@motion/project-store";

import type { RendererAdapter } from "../renderer-adapter/index.js";
import type {
  CapabilityRendererOverride,
  RendererDerivedInputs,
  RendererProbe,
  RendererRequirement,
  RendererSelection,
} from "../renderer-selection/index.js";

/** Stable diagnostic codes emitted by the N05-05 orchestration. */
export const EXPORT_ORCHESTRATION_DIAGNOSTIC_CODES = [
  "EXPORT_INVALID_OPTIONS",
  "EXPORT_PROJECT_NOT_FOUND",
  "EXPORT_SHOT_NOT_FOUND",
  "EXPORT_SELECTION_NO_MATCH",
  "EXPORT_DECLARED_DOCUMENT_UNREGISTERED",
  "EXPORT_EXECUTED_DOCUMENT_MISSING",
  "EXPORT_EXECUTED_DOCUMENT_MISMATCH",
  "EXPORT_RENDER_ARTIFACTS_MISSING",
  "EXPORT_RENDER_ARTIFACT_MISSING",
  "EXPORT_RENDER_ARTIFACT_INTEGRITY_MISMATCH",
  "EXPORT_RENDER_STEP_FAILED",
  "EXPORT_KINOCUT_FAILED",
  // FP04-FIX-01 (ACR-FACTORY-FP04-FIX-01-R2 §6 item 4): v1 image-sequence export
  // supports integer frame rates in [1, 60]; anything else is refused before
  // selection/render/kinocut.
  "EXPORT_UNSUPPORTED_FRAME_RATE",
  "EXPORT_PUBLISH_FAILED",
  "PREVIEW_NOT_DELIVERABLE",
  "EXPORT_PROVENANCE_COMMIT_FAILED",
  "EXPORT_COMPLETED",
  // FP24-audio-mix-mux-measure: the optional audio delivery stage.
  "EXPORT_AUDIO_FAILED",
  "EXPORT_AUDIO_STREAM_MISSING",
  // FP25-caption-track: the optional caption sidecar delivery stage.
  "EXPORT_CAPTIONS_FAILED",
  "EXPORT_CAPTIONS_MISSING",
  "EXPORT_CAPTIONS_OUT_OF_RANGE",
  // FP29-derivatives-license-binding: the license/attribution delivery gate wired
  // into the orchestration — a bound asset with no usable license fails closed
  // before any Project-state write (ACR-FACTORY-FP29-001 §6 item 4).
  "EXPORT_LICENSE_GATE_FAILED",
] as const;

/** One member of {@link EXPORT_ORCHESTRATION_DIAGNOSTIC_CODES}. */
export type ExportOrchestrationDiagnosticCode =
  (typeof EXPORT_ORCHESTRATION_DIAGNOSTIC_CODES)[number];

/**
 * The stage at which an export orchestration failed (node §6.5: a failure event
 * is recorded, never as a success receipt).
 */
export const EXPORT_FAILURE_STAGES = [
  "validate",
  "selection",
  "render",
  "export",
  "publish",
  "commit",
] as const;

/** One member of {@link EXPORT_FAILURE_STAGES}. */
export type ExportFailureStage = (typeof EXPORT_FAILURE_STAGES)[number];

// ---------------------------------------------------------------------------
// N05-04 export seam (structural mirror; no `@motion/export-ffmpeg` import)
// ---------------------------------------------------------------------------

/** Structured description of the kinocut invocation (mirrors N05-04). */
export interface ExportInvocationSummary {
  /**
   * The operation that ran: `edit` (timeline) or `image-sequence` (the
   * frame-sequence export; ACR-FACTORY-FP04-FIX-01-R2 §6 item 4).
   */
  readonly operation: "edit" | "image-sequence";
  readonly command: string;
  readonly argv: readonly string[];
  readonly kinocutVersion: string | null;
  /** Timeline identity for `edit`; absent for `image-sequence`. */
  readonly timelineHash?: string;
  /** Ordered frame-content-list identity for `image-sequence`. */
  readonly frameListHash?: string;
  /** Patched kinocut source commit recorded for the image-sequence build. */
  readonly patchedSourceSha?: string | null;
  /** Capabilities attested for the executable that ran, when attested. */
  readonly capabilities?: {
    readonly exactProbe: boolean;
    readonly exactImageSequence?: boolean;
  } | null;
}

/** A content-addressed reference to the produced artifact (mirrors N05-04). */
export interface ExportArtifactRef {
  readonly path: string;
  readonly contentHash: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly durationSeconds: number | null;
  readonly resolution: string | null;
}

/** First-frame thumbnail captured by kinocut (mirrors N05-04). */
export interface ExportFrameEvidence {
  readonly kind: string;
  readonly encoding: string;
  readonly data: string;
  readonly contentHash: string;
}

/** Client-observed resource usage for the call (mirrors N05-04). */
export interface ExportResourceUsage {
  readonly wallClockMs: number;
  readonly stdoutBytes: number;
  readonly stderrBytes: number;
  readonly timelineBytes: number;
}

/** Receipt-ready result of one kinocut invocation (mirrors N05-04 `ExportResult`). */
export interface ExportInvokerResult {
  readonly inputTimelineHash: string;
  readonly invocation: ExportInvocationSummary;
  readonly output: ExportArtifactRef;
  readonly resourceUsage: ExportResourceUsage;
  readonly frameEvidence: ExportFrameEvidence | null;
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/**
 * A kinocut JSON timeline document (opaque here).
 *
 * The concrete schema is kinocut's, not this repo's B′ IR; the orchestration
 * only assembles the clip sources from the rendered artifacts, so it keeps the
 * timeline open exactly as N05-04 does.
 */
export interface ExportTimeline {
  readonly [key: string]: unknown;
}

/** Where the export should be written and in what container (mirrors N05-04). */
export interface ExportOutputSpec {
  readonly outputPath: string;
  readonly format?: string;
  readonly quality?: string;
}

/** One ordered frame of an image-sequence export (mirrors N05-04). */
export interface ExportImageSequenceFrame {
  readonly path: string;
  /** The rendered artifact's content address; the ordered list identity. */
  readonly contentHash: string;
}

/**
 * The typed image-sequence payload used by the frame-sequence export
 * (ACR-FACTORY-FP04-FIX-01-R2 §6 item 4). `fps` is the composition rate, passed
 * through unchanged; v1 accepts integers in `[1, 60]` only.
 */
export interface ExportImageSequenceRequest {
  readonly frames: readonly ExportImageSequenceFrame[];
  readonly fps: number;
}

/**
 * Input to an {@link ExportInvoker} (mirrors N05-04 `ExportRequest`).
 *
 * Exactly one of `timeline` (legacy `edit` callers, e.g. sequence assembly) or
 * `imageSequence` (the single-shot frame-sequence export) is set.
 */
export interface ExportInvocationRequest {
  /** The kinocut JSON timeline for the `edit` operation. */
  readonly timeline?: ExportTimeline;
  /** The ordered frame sequence for the `image-sequence` operation. */
  readonly imageSequence?: ExportImageSequenceRequest;
  readonly outputSpec: ExportOutputSpec;
}

/**
 * Options passed through to the export invoker (mirrors the subset of N05-04
 * `ExportViaKinocutOptions` that this node forwards). `transport` is omitted on
 * purpose: the transport seam is owned by the injected invoker.
 */
export interface ExportInvokerOptions {
  readonly allowedRoots?: readonly string[];
  readonly timeoutMs?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  readonly tempDir?: string;
  readonly now?: () => number;
}

/**
 * The single injection point through which N05-05 reaches N05-04.
 *
 * `exportViaKinocut` from `@motion/export-ffmpeg` satisfies this type
 * structurally, so the caller wires it in without `@motion/core` importing the
 * concrete package (boundary rule B). A test injects a fake that writes a real
 * artifact file without touching FFmpeg.
 */
export type ExportInvoker = (
  request: ExportInvocationRequest,
  options?: ExportInvokerOptions,
) => Promise<ExportInvokerResult>;

// ---------------------------------------------------------------------------
// FP24-audio-mix-mux-measure: audio delivery seam (structural mirror)
// ---------------------------------------------------------------------------

/**
 * One typed audio track to mix into the already-rendered video (FP24,
 * ACR-FACTORY-FP24-001 §6 item 2).
 *
 * `casRef` is the content address of the audio asset (recorded on provenance);
 * `path` is its resolved on-disk location the invoker hands to kinocut. `path`
 * is never rendered to a model (I-1/I-2).
 */
export interface AudioDeliveryTrack {
  readonly casRef: string;
  readonly path: string;
  readonly startSeconds: number;
  readonly gain: number;
  readonly fadeInSeconds?: number;
  readonly fadeOutSeconds?: number;
}

/** The audio delivery request for one export. */
export interface AudioDeliveryRequest {
  /** The content address of the AudioDocument resolved for this revision. */
  readonly audioDocumentRef: string;
  readonly tracks: readonly AudioDeliveryTrack[];
  /** Keep the source video's own audio and mix into it. Defaults to false. */
  readonly keepSourceAudio?: boolean;
  /** Optional AAC bitrate hint, e.g. `192k`. */
  readonly audioBitrate?: string;
}

/** The mux settings recorded on the receipt (AI-13). */
export interface AudioMuxSettingsTrace {
  readonly keepSourceAudio: boolean;
  readonly audioBitrate: string | null;
  readonly trackCount: number;
}

/** One audio input recorded on the receipt (AI-12). */
export interface AudioInputTrace {
  readonly casRef: string;
  readonly startSeconds: number;
  readonly gain: number;
  readonly fadeInSeconds: number | null;
  readonly fadeOutSeconds: number | null;
}

/** Receipt-ready result of one mix+mux invocation (mirrors N05-04 `AudioMixResult`). */
export interface AudioMixInvokerResult {
  readonly output: ExportArtifactRef;
  readonly audioInputs: readonly AudioInputTrace[];
  readonly muxSettings: AudioMuxSettingsTrace;
  /** The number of audio streams the produced output carries (0 = fail closed). */
  readonly outputAudioTrackCount: number;
  readonly kinocutVersion: string | null;
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** Input handed to an {@link AudioMixMuxInvoker}. */
export interface AudioMixInvocationRequest {
  readonly videoPath: string;
  readonly tracks: readonly AudioDeliveryTrack[];
  readonly outputPath: string;
  readonly keepSourceAudio: boolean;
  readonly audioBitrate?: string;
}

/**
 * The injection point through which the export orchestration reaches the FP24
 * mix+mux operation.
 *
 * `mixAndMux` from `@motion/export-ffmpeg` satisfies this type structurally, so
 * the caller wires it in without `@motion/core` importing the concrete package
 * (boundary rule B). The orchestration itself never builds an FFmpeg command or
 * filtergraph (I-13).
 */
export type AudioMixMuxInvoker = (
  request: AudioMixInvocationRequest,
  options?: ExportInvokerOptions,
) => Promise<AudioMixInvokerResult>;

// ---------------------------------------------------------------------------
// FP25-caption-track: caption sidecar delivery seam (ACR-FACTORY-FP25-001 §6.4)
// ---------------------------------------------------------------------------

/**
 * A declared caption delivery for one export (FP25, ACR-FACTORY-FP25-001 §6.4).
 *
 * `captionTrackRef` is the CAS ref of the revision's CaptionTrack (recorded on
 * provenance); `track` is the already-resolved, validated document; `format` is
 * the sidecar format to publish; `casRoot` is the trusted host CAS directory the
 * sidecar bytes are written through (the SAME shared FP02 byte writer, no second
 * writer). When present, a sidecar is serialized, stored as a CAS object and
 * published atomically with the delivery; a declared caption set that is empty,
 * out-of-range or unwritable fails closed and publishes nothing.
 */
export interface CaptionDeliveryRequest {
  readonly captionTrackRef: string;
  readonly track: CaptionTrack;
  readonly format: CaptionSidecarFormat;
  /** Trusted CAS root the sidecar bytes are written into (shared byte writer). */
  readonly casRoot: string;
}

/** The caption delivery block recorded on the receipt (FP25, ACR §6.4). */
export interface ExportReceiptCaptions {
  /** The content address of the CaptionTrack resolved for this export. */
  readonly captionTrackRef: string;
  /** The content address of the published SRT/WebVTT sidecar. */
  readonly captionSidecarRef: string;
  readonly format: CaptionSidecarFormat;
  readonly language: string;
  readonly cueCount: number;
  /** The delivery fps the sidecar timestamps were derived from. */
  readonly fps: number;
}

// ---------------------------------------------------------------------------
// Render step output
// ---------------------------------------------------------------------------

/**
 * One already-rendered, content-addressed artifact produced by the N05-01
 * renderer adapter (a still image or a frame sequence member).
 *
 * `contentHash` is the N02-04 content address and `path` its on-disk location.
 * The orchestration re-hashes `path` before export (content-addressing
 * integrity), so a mismatched artifact is a hard failure, never a silent export
 * (node §6.1 "校验结果"). No raw bytes cross this boundary (AI-05/AI-18).
 */
export interface RenderedArtifact {
  readonly contentHash: string;
  readonly path: string;
  /** Container/extension hint, e.g. `png`. */
  readonly format?: string;
  /** FP16: true when this artifact was produced by the in-process preview session. */
  readonly preview?: boolean;
}

/**
 * The render step seam: given the N05-03 selection (whose `adapter` is the
 * actually selected renderer, fallback-aware) and the ACR-FACTORY-FP04-001 §6
 * item 5 render context, produce the rendered artifacts and the executed-
 * document evidence.
 *
 * The default production path (FP04) resolves the Shot's declared document
 * through FP02, materializes it into a Core-owned directory, hands the adapter
 * only a {@link import("../renderer-adapter/index.js").CoreDocumentHandle} and
 * returns the resolver-derived `executedDocument`. The previous array-returning
 * shape `(selection) => Promise<readonly RenderedArtifact[]>` remains accepted
 * for the harness/test seams only; it yields no executed evidence and FP03
 * refuses it.
 */
export type RenderStep = (
  selection: RendererSelection,
  context: RenderStepContext,
) => Promise<RenderStepResult | readonly RenderedArtifact[]>;

/**
 * Execution context handed to a {@link RenderStep} (ACR-FACTORY-FP04-001 §6
 * item 5).
 *
 * It carries the declared binding identity (`declaredDocument`), the owning
 * project/shot/revision, the Shot's time, a `FrameClockConfig` derived from the
 * project composition (fps/width/height) and the Shot duration, and the seed.
 * The production step resolves the declared `{ref, kind}` through FP02; the
 * executed identity is read from that resolver result, never copied from the
 * declaration.
 */
export interface RenderStepContext {
  readonly projectId: string;
  readonly shotId: string;
  /** The revision the render is anchored to (the canonical head at export time). */
  readonly revisionId: string;
  /** The declared document identity from the Shot's `RendererBinding` (AI-07). */
  readonly declaredDocument: {
    readonly ref: string;
    readonly kind: string;
  };
  /** The Shot's frame time. */
  readonly time: {
    readonly startFrame: number;
    readonly durationInFrames: number;
  };
  /** Frame clock derived from the project composition and the Shot duration. */
  readonly config: FrameClockConfig;
  /** Deterministic render seed (a fixed project default). */
  readonly seed: number;
  /**
   * Optional renderer-neutral capability-effect input contribution
   * (ACR-FACTORY-FP07-001 §6 item 1), already resolved by the caller through the
   * effect seam. The production RenderStep forwards it unchanged to the adapter.
   * Absent means the Shot declared no invocation (or the caller did not resolve
   * effects) and the render carries no capability effect.
   */
  readonly effectInputProps?: Readonly<Record<string, unknown>>;
}

/**
 * The document identity that ACTUALLY executed (ACR-FACTORY-FP04-001 §6 item 5).
 *
 * It is filled only from the FP02 resolver result of this render and is never
 * copied from the declaration. Carrying and verifying it in the receipt is
 * FP03's contract (ACR-FACTORY-FP03-001 §6.1); FP04 adds no receipt field, edge
 * or column.
 */
export interface ExecutedDocument {
  readonly ref: string;
  readonly kind: string;
  readonly version: string;
  readonly admissionId: number;
}

/**
 * The result of a document-driven {@link RenderStep} (ACR-FACTORY-FP04-001 §6
 * item 5): the rendered artifacts plus the executed-document evidence.
 */
export interface RenderStepResult {
  readonly artifacts: readonly RenderedArtifact[];
  readonly executedDocument: ExecutedDocument;
}

// ---------------------------------------------------------------------------
// Provenance receipt
// ---------------------------------------------------------------------------

/** A node on the AI-12 lineage chain. */
export interface ExportReceiptChainNode {
  readonly nodeKind: string;
  readonly nodeId: string;
}

/**
 * The audio delivery block recorded on the receipt (FP24, ACR-FACTORY-FP24-001
 * §6 item 4): the declared AudioDocument, the audio inputs and the mux settings,
 * as additive fields. Present only when audio was delivered.
 */
export interface ExportReceiptAudio {
  /** The content address of the AudioDocument resolved for this export. */
  readonly audioDocumentRef: string;
  readonly audioInputs: readonly AudioInputTrace[];
  readonly muxSettings: AudioMuxSettingsTrace;
  /** The number of audio streams the published artifact carries. */
  readonly outputAudioTrackCount: number;
  readonly kinocutVersion: string | null;
}

/** The renderer facts the receipt must carry (AI-09, §7-4). */
export interface ExportReceiptRenderer {
  readonly preferredRendererId: string;
  /** The renderer that ACTUALLY executed (a fallback hit included). */
  readonly selectedRendererId: string;
  readonly selectedRendererVersion: string;
  readonly fallbackOccurred: boolean;
  readonly fallbackReason: string | null;
  readonly capabilityOverrideApplied: boolean;
  readonly derivedCacheKey: string | null;
}

/**
 * FP29 Shot↔media binding listed on the receipt (ACR-FACTORY-FP29-001 §6 item 6).
 *
 * `assetRef` is the DECLARED binding identity (the Shot revision's bound media,
 * persisted by `bindShotMedia`); `materializedHash` is the `sha256:` re-verified
 * when the source was materialized for this delivery. For an admitted asset the
 * verified copy hashes back to the same content address, so the two are equal by
 * construction. `license`/`attribution` are the asset's DECLARED declarations.
 */
export interface ExportReceiptMediaBinding {
  readonly shotId: string;
  readonly assetRef: string;
  readonly interval: { readonly startFrame: number; readonly durationInFrames: number } | null;
  readonly license: string | null;
  readonly attribution: string | null;
  readonly materializedHash: string;
}

/** One license gate check as carried on the receipt. */
export interface ExportReceiptLicenseCheck {
  readonly checkId: string;
  readonly gate: string;
  readonly verdict: string;
  readonly confidence: string;
  readonly code: string;
  readonly message: string;
}

/**
 * The FP29 license/attribution delivery gate outcome on the receipt
 * (ACR-FACTORY-FP29-001 §6 item 4). A delivered receipt always carries this
 * block; `verdict` is `fail` only when a fail-closed check blocked, in which case
 * no receipt is returned at all (the export fails closed).
 */
export interface ExportReceiptLicense {
  readonly verdict: "pass" | "fail";
  readonly results: readonly ExportReceiptLicenseCheck[];
  /** The check ids that failed closed (empty on a passing delivery). */
  readonly blockedBy: readonly string[];
}

/**
 * The provenance receipt (node §9).
 *
 * Every field is reconstructable from the N02-05 provenance-edge store —
 * {@link import("./receipt.js").readExportReceipt} rebuilds it from
 * `traceLineage` — so it is not orchestration-layer shadow data.
 */
export interface ExportReceipt {
  readonly projectId: string;
  readonly shotId: string;
  /** The revision the receipt's edges are recorded against. */
  readonly revisionId: string;
  readonly renderJobId: string;
  readonly compositionId: string;
  /**
   * The document identity the Shot DECLARED at export time (the Shot's
   * `renderer.document.ref`, read from Project truth, never from the caller).
   * This is a declaration, not proof of what ran.
   */
  readonly declaredDocumentRef: string;
  /**
   * The document identity that ACTUALLY executed (ACR-FACTORY-FP03-001 §6.1).
   *
   * Execution evidence, never acceptance: it comes only from the
   * `executedDocument` the document-driven RenderStep returns (the FP02 resolver
   * result of this render) and is NEVER copied from `declaredDocumentRef`.
   * Success requires `executedDocumentRef === declaredDocumentRef`; a resolver
   * error, a mismatch, or a step with no executed evidence fails closed before
   * any render output is accepted.
   */
  readonly executedDocumentRef: string;
  /** Content-addressed source assets feeding the shot (declared lineage). */
  readonly sourceAssets: readonly string[];
  /** Content-addressed rendered artifacts handed to kinocut. */
  readonly renderedArtifacts: readonly string[];
  /** The AI-12 chain, asset → shot → render → composition → final. */
  readonly chain: readonly ExportReceiptChainNode[];
  readonly renderer: ExportReceiptRenderer;
  /** N05-04 invocation summary (timeline hash, argv, version). */
  readonly kinocut: ExportInvocationSummary;
  readonly finalArtifact: ExportArtifactRef;
  readonly frameEvidence: ExportFrameEvidence | null;
  readonly resourceUsage: ExportResourceUsage;
  readonly diagnostics: readonly DiagnosticEnvelope[];
  /**
   * FP24 additive audio block: present only when audio was delivered (a mix+mux
   * ran). Its inputs are persisted as provenance edges, so the audio lineage is
   * reconstructable from the edge store.
   */
  readonly audio?: ExportReceiptAudio;
  /**
   * FP25 additive caption block: present only when captions were delivered (a
   * sidecar was published). Its track/sidecar refs are persisted as provenance
   * edges, so the caption lineage is reconstructable from the edge store.
   */
  readonly captions?: ExportReceiptCaptions;
  /**
   * FP29 additive Shot↔media binding block: the bound media of the delivered
   * Shot with its declared license/attribution, read from the append-only
   * `shot_media_bindings` table. Present on every delivery (possibly empty).
   */
  readonly mediaBindings?: readonly ExportReceiptMediaBinding[];
  /** M2 persistent production run ID when executed through `runManagedProduction`. */
  readonly productionRunId?: string;
  /**
   * FP29 additive license gate block: the `delivery.license` (fail-closed) and
   * `delivery.license.use` (advisory) outcomes for the delivered Shot. Always
   * present on a returned receipt (a fail-closed failure returns no receipt).
   */
  readonly license?: ExportReceiptLicense;
}

/** A successful atomic export (final artifact published + receipt committed). */
export interface ExportSuccess {
  readonly ok: true;
  readonly receipt: ExportReceipt;
}

/** A failed export: no Project-state change, diagnostics for troubleshooting. */
export interface ExportFailure {
  readonly ok: false;
  readonly stage: ExportFailureStage;
  /** Stable machine-readable reason code. */
  readonly reason: string;
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** Discriminated export outcome (node §9 `ExportOutcome`). */
export type ExportOutcome = ExportSuccess | ExportFailure;

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/**
 * Options for {@link import("./orchestrate.js").performAtomicExport}.
 *
 * The available adapters, the export invoker and the render artifacts are all
 * injected: this keeps `@motion/core` free of concrete renderer/export imports
 * (boundary rule B) and makes the whole flow deterministically testable.
 */
export interface AtomicExportOptions {
  /** Structured requirement signal for N05-03 selection. */
  readonly requirement: RendererRequirement;
  /** The available v1 CORE adapter instances (injected). */
  readonly adapters: readonly RendererAdapter[];
  /** The N05-04 export seam (injected; the sole post-processing call point). */
  readonly exportInvoker: ExportInvoker;
  /** Toolchain version string (Node / Chromium / FFmpeg) for the environment edge. */
  readonly toolchainVersion: string;
  /** Where the export writes, and its container/quality. */
  readonly outputSpec: ExportOutputSpec;
  /** Directory the final content-addressed artifact is atomically published into. */
  readonly finalArtifactDirectory: string;
  /**
   * Pre-rendered artifacts with no executed-document evidence. Kept only so the
   * legacy harness seam still compiles; a path with no `renderStep` yields no
   * executed evidence and FP03 refuses it (ACR-FACTORY-FP03-001 §6.1). The
   * orchestrator independently resolves the Shot's declared document ref, so
   * there is no caller-supplied `sourceAssets` option any more.
   */
  readonly renderedArtifacts?: readonly RenderedArtifact[];
  /** Optional render step invoking the selected adapter. */
  readonly renderStep?: RenderStep;
  /** Optional Capability/Recipe renderer override (passed to N05-03). */
  readonly capabilityOverride?: CapabilityRendererOverride;
  /** Optional N02-04 derived-cache-key inputs (passed to N05-03). */
  readonly derivedInputs?: RendererDerivedInputs;
  /**
   * Optional renderer-neutral capability-effect input contribution
   * (ACR-FACTORY-FP07-001 §6 item 1). When present it is threaded into the
   * {@link RenderStepContext} so the render step forwards it to the adapter.
   */
  readonly effectInputProps?: Readonly<Record<string, unknown>>;
  /** Optional probe enabling N05-03 preferred+fallback execution. */
  readonly probe?: RendererProbe;
  /** Opaque render-job id; defaults to `render-job:<compositionId>`. */
  readonly renderJobId?: string;
  /** Opaque composition id; defaults to the derived cache key or a content hash. */
  readonly compositionId?: string;
  /** Options forwarded to the export invoker. */
  readonly exportOptions?: ExportInvokerOptions;
  /**
   * FP24 optional audio delivery: the resolved AudioDocument ref plus its typed
   * tracks. When present, a mix+mux stage runs through {@link mixAndMuxInvoker}
   * after the video is produced and before publish; the mixed artifact becomes
   * the delivered artifact, and a declared-audio-but-no-stream output fails
   * closed (ACR-FACTORY-FP24-001 §6 item 4).
   */
  readonly audio?: AudioDeliveryRequest;
  /** The injected FP24 mix+mux seam; required when {@link audio} is present. */
  readonly mixAndMuxInvoker?: AudioMixMuxInvoker;
  /**
   * FP25 optional caption delivery: the resolved CaptionTrack ref, its typed
   * document, the sidecar format and the CAS root. When present a sidecar is
   * written through the shared byte writer and published atomically with the
   * delivery; the receipt gains a `captions` block and caption lineage edges
   * (ACR-FACTORY-FP25-001 §6.4).
   */
  readonly captions?: CaptionDeliveryRequest;
  /** Overridable for deterministic tests; defaults to now (ISO-8601). */
  readonly recordedAt?: string;
}
