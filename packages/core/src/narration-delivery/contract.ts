// FP49-production-audio-caption-wiring — narration delivery contracts
// (ACR-FACTORY-FP49-001 §6 items 1, 2, 3 and 4).
//
// This module defines the closed typed carrier for narration (`narration.speak`
// version `1`, a `CapabilityInvocation` written through the existing
// `update_shot.patch.capability`), the host-only delivery port the composition
// root installs, and the shapes of the pure derived documents. It adds no MCP
// tool, no schema field and no migration; every field here is data the model may
// write through an existing field (`params`/`time`) or host configuration that
// never reaches a model (paths, engine, CAS root).
import type {
  AudioDocument,
  CaptionSidecarFormat,
  CaptionTrack,
} from "@motion/project-store";

import type { CaptionBurnInCue } from "../frame-component/index.js";
import type { AudioMixMuxInvoker } from "../export-orchestration/contract.js";
import type { SynthesizeNarrationRequest } from "../tts/contract.js";

/** The closed capability id that carries a narration segment. */
export const NARRATION_CAPABILITY_ID = "narration.speak";
/** The only accepted narration capability version in v1. */
export const NARRATION_CAPABILITY_VERSION = "1";
/**
 * The closed set of capability ids that name a DELIVERY invocation rather than a
 * renderer effect. These never reach a renderer effect module (ACR-FACTORY-FP49-001
 * §6 item 1): the effect resolution partitions them out before `resolve.ts` runs.
 */
export const NARRATION_DELIVERY_CAPABILITY_IDS: readonly string[] = [NARRATION_CAPABILITY_ID];
/** The most narration segments one shot may carry (confirmed in spike S0). */
export const MAX_NARRATION_SEGMENTS_PER_SHOT = 16;
/**
 * The longest narration text (in characters) whose burn-in at the default font
 * size is guaranteed to stay inside a 1920x1080 and a 1280x720 frame (spike S0
 * section (d); the narrower 1280x720 frame is the binding case).
 */
export const MAX_NARRATION_TEXT_CHARS_FOR_BURN_IN = 48;
/** The default burn-in font size (mirrors the FP25 burn-in component default). */
export const NARRATION_BURN_IN_FONT_SIZE = 28;

/** Stable, typed outcome codes for the narration delivery path. */
export const NARRATION_DELIVERY_ERROR_CODES = [
  /** A `narration.speak` invocation is malformed (closed key set, types). */
  "NARRATION_INVALID_INVOCATION",
  /** The voice is not in the repository voice registry. */
  "NARRATION_UNKNOWN_VOICE",
  /** A non-`local` (gateway) voice would make `render` a paid call. */
  "NARRATION_GATEWAY_VOICE_UNSUPPORTED",
  /** The requested language is not supported by the voice. */
  "NARRATION_LANGUAGE_UNSUPPORTED",
  /** `speed` is outside the closed range. */
  "NARRATION_SPEED_OUT_OF_RANGE",
  /** The narration text fails the safety gate. */
  "NARRATION_TEXT_UNSAFE",
  /** The narration text is longer than the hard cap. */
  "NARRATION_TEXT_TOO_LONG",
  /** The narration text is longer than the burn-in bound (S0). */
  "NARRATION_TEXT_TOO_LONG_FOR_BURN_IN",
  /** The window (`time.durationInFrames`) is missing (a narration window is required). */
  "NARRATION_WINDOW_REQUIRED",
  /** The window does not lie inside the shot. */
  "NARRATION_WINDOW_OUTSIDE_SHOT",
  /** Two narration windows in one shot overlap. */
  "NARRATION_WINDOWS_OVERLAP",
  /** More than {@link MAX_NARRATION_SEGMENTS_PER_SHOT} segments in one shot. */
  "NARRATION_TOO_MANY_SEGMENTS",
  /** The host delivery port is absent or not configured (non-production assembly). */
  "NARRATION_DELIVERY_NOT_CONFIGURED",
  /** The measured clip is longer than the declared window (nothing is truncated). */
  "NARRATION_EXCEEDS_WINDOW",
  /** The host TTS runtime (PINS/isolation) is unavailable. */
  "NARRATION_RUNTIME_UNAVAILABLE",
  /** The revision being rendered carries an attached audio/caption ref. */
  "NARRATION_REVISION_REF_UNSUPPORTED",
  /** A resolved narration asset could not be located or measured. */
  "NARRATION_ASSET_UNRESOLVED",
] as const;

/** One member of {@link NARRATION_DELIVERY_ERROR_CODES}. */
export type NarrationDeliveryErrorCode = (typeof NARRATION_DELIVERY_ERROR_CODES)[number];

/** A typed narration-delivery refusal. */
export class NarrationDeliveryError extends Error {
  readonly code: NarrationDeliveryErrorCode;

  constructor(code: NarrationDeliveryErrorCode, message: string) {
    super(message);
    this.name = "NarrationDeliveryError";
    this.code = code;
  }
}

/** The closed `narration.speak` parameter set (mirrors `synthesizeNarration`). */
export interface NarrationSpeakParams {
  readonly text: string;
  readonly voiceId: string;
  readonly language: string;
  readonly speed?: number;
}

/** A validated narration segment extracted from a Shot's capability array. */
export interface NarrationSegment {
  readonly shotId: string;
  /** Index of the invocation within the shot's `narration.speak` segments. */
  readonly index: number;
  /** Shot-relative first frame of the declared window. */
  readonly atFrame: number;
  /** The declared window length in frames (always present for narration). */
  readonly windowFrames: number;
  readonly params: NarrationSpeakParams;
}

/** Host/session identity of one synthesis (never supplied by a model). */
export interface NarrationDeliveryContext {
  readonly projectId: string;
  readonly revisionId: string;
  readonly shotId: string;
  readonly segmentIndex: number;
}

/** The host-observed result of one narration synthesis. */
export interface NarrationSynthesizedClip {
  /** The CAS ref of the ingested WAV. */
  readonly audioAssetRef: string;
  /** The canonical request hash (the reuse key reported by `synthesizeNarration`). */
  readonly canonicalRequestHash: string;
  /** Wall-clock synthesis seconds (diagnostics only). */
  readonly synthSeconds: number;
}

/**
 * The host-only narration delivery port (ACR-FACTORY-FP49-001 §6 item 3).
 *
 * Every field is host configuration: the CAS root, the mix+mux seam, the sidecar
 * format and the synthesis/measurement operations. None is reachable from a
 * model. The port is composed in the process root from the host TTS runtime
 * configuration; when it is absent (non-production assembly) no narration
 * invocation is accepted at write time and a persisted one refuses the render.
 */
export interface NarrationDeliveryPort {
  /** The trusted CAS root the derived documents and sidecar are written into. */
  readonly casRoot: string;
  /** The FP24 mix+mux seam (kinocut only; the sole FFmpeg call point). */
  readonly mixAndMuxInvoker: AudioMixMuxInvoker;
  /** The caption sidecar format published with the delivery. */
  readonly captionFormat: CaptionSidecarFormat;
  /** True when the port is fully wired (host runtime + CAS + mux available). */
  isConfigured(): boolean;
  /** Synthesise one narration clip (reuse by request hash); host-built runner. */
  synthesize(
    request: SynthesizeNarrationRequest,
    context: NarrationDeliveryContext,
  ): Promise<NarrationSynthesizedClip>;
  /** Measure one CAS audio asset's duration in seconds through kinocut only. */
  probeAudioDurationSeconds(casRef: string): Promise<number>;
  /** Resolve a CAS audio ref to its on-disk path (never rendered to a model). */
  resolveAssetPath(casRef: string): string;
}

/** The delivery scope of one derivation. */
export type NarrationScope = "shot" | "project";

/** A shot and its position in the delivery timeline (0 for `scope: "shot"`). */
export interface NarrationShotRef {
  readonly shotId: string;
  readonly deliveryStartFrame: number;
}

/** One narration segment with its resolved, measured asset. */
export interface ResolvedNarrationSegment {
  readonly shotId: string;
  readonly atFrame: number;
  readonly windowFrames: number;
  readonly text: string;
  readonly language: string;
  readonly audioAssetRef: string;
  /** The measured clip length in frames (never longer than `windowFrames`). */
  readonly clipDurationInFrames: number;
}

/** Input of {@link import("./derive.js").deriveNarrationDelivery}. Pure data. */
export interface DeriveNarrationDeliveryInput {
  readonly fps: number;
  readonly scope: NarrationScope;
  readonly shots: readonly NarrationShotRef[];
  readonly segments: readonly ResolvedNarrationSegment[];
  /** The delivered duration in frames (shot length or project total). */
  readonly durationInFrames: number;
}

/** The pure derived documents of one narration delivery. */
export interface DerivedNarrationDelivery {
  readonly audioDocument: AudioDocument;
  readonly captionTrack: CaptionTrack;
  readonly burnInCuesByShot: ReadonlyMap<string, readonly CaptionBurnInCue[]>;
}
