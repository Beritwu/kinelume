// FP34-tts-provider (phase A) — the local narration contracts and the runner seam
// (ACR-FACTORY-FP34-001 §6 item 1 kept as approved; ACR-FACTORY-FP34-002 §6).
//
// `synthesizeNarration({ text, voiceId, language, speed })` returns an audio
// asset ref plus the "timing none" state and a provenance record. It is an
// internal Core operation, NEVER a model-visible tool: no engine name, path, URL,
// model path, SSML string, reference audio or free engine parameter is visible to
// a model (I-1/I-2/I-3). The nine-tool surface is unchanged.
//
// THE RUNNER SEAM (I-14). This is the ONLY place narration execution reaches an
// engine. PHASE A ships a deterministic fake implementation
// (`createFakeTtsRunner`) used for contract and negative tests only. PHASE B
// replaces the single seam implementation with one that runs the real pinned
// MeloTTS inside the FP30 AppContainer (`runIsolated` plus the FP30-FIX-01
// host-configured `runtimeRoots` grant), with no caller change. Phase A must NOT
// wire the real engine outside the sandbox.
import type { CostEventEntity, CostEventInput } from "../cost/contract.js";
import type { TtsEnginePinsConfig } from "./pins.js";

/** The only language the first delivery admits (ACR-FACTORY-FP34-002 §6). */
export const TTS_LANGUAGES = ["zh"] as const;
export type TtsLanguage = (typeof TTS_LANGUAGES)[number];

/** The closed speed range; the owner's listening default is 0.85. */
export const TTS_SPEED_MIN = 0.7;
export const TTS_SPEED_MAX = 1.2;
export const TTS_SPEED_DEFAULT = 0.85;

/** The narration-text character cap (node §6 item 1). */
export const TTS_MAX_TEXT_CHARS = 2000;

/**
 * The owner-set sandbox memory ceiling for one narration run (3 GiB, phase B).
 * The pinned MeloTTS peaks near 2.1 GB on this CPU host; the FP30 Job Object
 * enforces this cap fail-closed rather than letting the host swap.
 */
export const TTS_MEMORY_CEILING_BYTES = 3 * 1024 * 1024 * 1024;

/** The fixed sandbox output file name the host-owned launcher writes. */
export const TTS_OUTPUT_FILE_NAME = "narration.wav";

/** The model-visible request shape (`synthesizeNarration`). */
export interface SynthesizeNarrationRequest {
  /** Bounded narration script text. */
  readonly text: string;
  /** A registered voice id (`melo-zh-default` in the first delivery). */
  readonly voiceId: string;
  /** A language from {@link TTS_LANGUAGES}. */
  readonly language: string;
  /** Playback speed in `[`{@link TTS_SPEED_MIN}`, `{@link TTS_SPEED_MAX}`]`; default 0.85. */
  readonly speed?: number;
}

/** Host/session context (never supplied by a model). */
export interface TtsContext {
  readonly projectId: string;
  /** Session identity (I-8), recorded on the FP31 cost event. */
  readonly sessionId: string;
  readonly revisionId?: string;
  readonly shotId?: string;
}

/** The "timing is absent because the engine has none" state (never fabricated). */
export interface TtsTimingNone {
  readonly kind: "none";
  readonly reason: string;
}

/** Timing facts a runner may report. Phase A admits only `none`. */
export type TtsTiming = TtsTimingNone;

/** The typed invocation handed to a {@link TtsEngineRunner}. */
export interface TtsEngineInvocation {
  /** The normalised text (never the raw request text). */
  readonly normalizedText: string;
  readonly voiceId: string;
  readonly language: string;
  readonly speed: number;
  /** The built-in speaker id inside the pinned model. */
  readonly speakerId: string;
  /** Absolute path the runner writes the WAV to (chosen by Core, inside the workspace). */
  readonly outputPath: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
}

/** Raw observation of one engine run. */
export interface TtsEngineRunResult {
  readonly engineId: string;
  /** Engine version observed by the runner, or `null` when unrecorded. */
  readonly engineVersion: string | null;
  readonly timing: TtsTiming;
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly wallClockMs: number;
  /** Bounded engine stderr for diagnostics. */
  readonly stderr: string;
}

/**
 * The single seam through which narration reaches an engine. A runner returns
 * raw observation only; it builds no shell string and receives no path chosen by
 * a model. See the module header for the phase-B (FP30 `runIsolated`) replacement.
 */
export interface TtsEngineRunner {
  describe(): { readonly kind: string; readonly engineId: string };
  run(invocation: TtsEngineInvocation): Promise<TtsEngineRunResult>;
}

/** The narrow FP31 surface this operation needs (a real {@link import("../cost/contract.js").CostGovernanceApi} satisfies it). */
export interface TtsCostRecorder {
  recordCostEvent(event: CostEventInput): Promise<CostEventEntity>;
}

/** Options of {@link import("./synthesize.js").synthesizeNarration}. */
export interface SynthesizeNarrationOptions {
  /** The runner seam (see the module header). Required; a missing runner fails closed. */
  readonly runner?: TtsEngineRunner;
  /** Host-configured engine pin set. Required. */
  readonly pins?: TtsEnginePinsConfig;
  /** The FP31 recorder; local runs must not bypass FP31. Required. */
  readonly cost?: TtsCostRecorder;
  /** Host/session context. Required. */
  readonly context?: TtsContext;
  /** An existing, real scratch directory for the engine output (I-3). Required. */
  readonly workspace?: string;
  /** Host-supplied allowed workspace roots; the workspace must sit under one when given. */
  readonly allowedWorkspaceRoots?: readonly string[];
  /** Per-run wall-clock ceiling (I-4). */
  readonly timeoutMs?: number;
  /** Per-run output byte ceiling (I-4). */
  readonly maxOutputBytes?: number;
  /** I-4 byte ceiling for the audio ingest. */
  readonly maxBytes?: number;
  /** I-4 wall-clock ceiling for the audio ingest. */
  readonly maxWallClockMs?: number;
  /** Currency of the genuine zero-cost LOCAL_COMPUTE event; defaults to `USD`. */
  readonly costCurrency?: string;
  /** Injectable clock (epoch ms) for deterministic tests. */
  readonly now?: () => number;
  /** Overridable timestamp; defaults to `now()`. */
  readonly createdAt?: string;
}

/** Engine facts recorded in provenance. */
export interface TtsProvenanceEngine {
  readonly id: string;
  readonly name: string;
  readonly version: string | null;
  readonly sourceCommit: string | null;
}

/** One model/weights file recorded in provenance. */
export interface TtsProvenanceModel {
  readonly id: string;
  readonly sha256: string;
}

/** The full provenance record of one narration (node §6 item 4; ACR §6 item 7). */
export interface TtsProvenance {
  readonly producerKind: "local";
  readonly engine: TtsProvenanceEngine;
  readonly models: readonly TtsProvenanceModel[];
  readonly voiceId: string;
  readonly language: string;
  readonly speed: number;
  /** Hash of the raw request text. */
  readonly rawTextHash: string;
  /** Hash of the normalised text (ACR-FACTORY-FP34-002 §6 item 1). */
  readonly normalizedTextHash: string;
  /** The un-normalised spans passed through unchanged. */
  readonly unnormalizedFragments: readonly string[];
  /** The canonical request hash (reuse key, not a global dedupe key). */
  readonly canonicalRequestHash: string;
  readonly producerRunId: string;
  /** The FP30 isolation profile id; `null` in phase A (the seam is not yet sandboxed). */
  readonly isolationProfile: string | null;
  /** Voice/model licence id and attribution (ACR §6 item 7). */
  readonly license: { readonly id: string; readonly attribution: string };
  readonly timing: TtsTiming;
  readonly generatedAt: string;
}

/** The result of a successful {@link import("./synthesize.js").synthesizeNarration}. */
export interface NarrationResult {
  readonly audioAssetRef: string;
  /** `sha256:` ref of the timing asset, or `null` for the "timing none" state. */
  readonly timingAssetRef: string | null;
  /** Why timing is absent, when {@link timingAssetRef} is `null`. */
  readonly timingNoneReason: string | null;
  /** A separate provenance record ref, or `null` when provenance is embedded on the asset. */
  readonly provenanceRef: string | null;
  readonly voiceId: string;
  readonly language: string;
  readonly speed: number;
  readonly normalizedText: string;
  readonly unnormalizedFragments: readonly string[];
  readonly canonicalRequestHash: string;
  /** The audio asset's content address; equals the hash of the received bytes. */
  readonly audioAssetHash: string;
  readonly sizeBytes: number;
  /** True when this call ingested a new asset; false on a request-hash reuse. */
  readonly created: boolean;
  readonly provenance: TtsProvenance;
}
