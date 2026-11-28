// M3-01 Blender Cycles Renderer — shared contracts and pinned constants.
//
// Sources of truth:
//   - docs/construction/VM-ECOSYSTEM-V2/M3-01-renderer-blender.md §1–§4.
//   - packages/core/src/renderer-adapter/contract.ts (the unified
//     `RendererAdapter` reused verbatim by ./blender-adapter.ts).
//   - packages/browser-runtime/src/frame-clock/contract.ts (N04-01 frame
//     addressing; `FrameClockConfig` is reused, never redefined).
//
// This module fixes only the shapes exchanged inside this package: the scene
// document, the stage presets, the render engine seam and the still/frame
// results. It reuses the N04 frame-clock, diagnostic and N05-01 output types.

import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import type { ContentHash } from "@motion/core/renderer-adapter";

import type {
  CinematicCameraRig,
  CinematicCameraRigInput,
  EvaluatedCameraPose,
} from "./camera-rig.js";

/** The frozen renderer id recorded in every adapter output. */
export const BLENDER_RENDERER_ID = "blender-cycles";

/** Compile-time union of the renderer id. */
export type BlenderRendererId = typeof BLENDER_RENDERER_ID;

/** The pinned renderer version recorded in every adapter output. */
export const BLENDER_RENDERER_VERSION = "1.0.0";

/** Compile-time union of the renderer version. */
export type BlenderRendererVersion = typeof BLENDER_RENDERER_VERSION;

/** The document kind this renderer accepts. */
export const BLENDER_SCENE_KIND = "blender-scene";

/** Media type of every still/frame this renderer emits. */
export const BLENDER_FRAME_FORMAT = "png";

/** Built-in parameterized PBR stage presets (zero raw `bpy` for models). */
export const BLENDER_STAGE_PRESETS = [
  "frosted-glass-showcase",
  "obsidian-metal-data-stage",
  "storybook-miniature-diorama",
] as const;

/** Compile-time union derived from {@link BLENDER_STAGE_PRESETS}. */
export type BlenderStagePreset = (typeof BLENDER_STAGE_PRESETS)[number];

/** Cycles compute devices this renderer can request. */
export const BLENDER_CYCLE_DEVICES = ["CPU", "CUDA", "OPTIX", "METAL"] as const;

/** Compile-time union derived from {@link BLENDER_CYCLE_DEVICES}. */
export type BlenderCycleDevice = (typeof BLENDER_CYCLE_DEVICES)[number];

/** Default Cycles sample count for final renders. */
export const BLENDER_DEFAULT_SAMPLES = 64;

/** Default per-render wall-clock budget. */
export const BLENDER_DEFAULT_TIMEOUT_MS = 600_000;

/** Default ceiling on frames per `renderRange` call. */
export const BLENDER_DEFAULT_MAX_FRAMES = 10_000;

/**
 * Typed stage content slots.
 *
 * Every slot is optional; the bridge applies stage-specific defaults. `colors`
 * is an sRGB palette (`#rrggbb`), `values` drives emissive bar heights, and
 * `screenImagePath` is an optional deterministic still texture.
 */
export interface BlenderSceneSlots {
  readonly colors?: readonly string[];
  readonly accentColor?: string;
  readonly title?: string;
  readonly values?: readonly number[];
  readonly screenImagePath?: string;
  readonly lightIntensity?: number;
  readonly roughness?: number;
  readonly metallic?: number;
}

/** Render settings as supplied by a caller (all knobs optional). */
export interface BlenderRenderSettingsInput {
  /** Defaults to `"CPU"`. */
  readonly device?: BlenderCycleDevice;
  /** Defaults to 64. */
  readonly samples?: number;
  /**
   * Defaults to `false` so the default pipeline is byte-deterministic.
   *
   * When `true` the bridge configures Cycles' OpenImageDenoise exactly as
   * requested. OIDN's multi-threaded inference is not bit-stable on this
   * Blender 4.2.9 build (its albedo/normal passes and thread reductions cause
   * ±1 LSB variation between runs), so callers that need random-seek
   * byte-identical output must leave this `false`.
   */
  readonly useDenoising?: boolean;
  /** Defaults to `false`; when true outputs RGBA (PNG color type 6). */
  readonly transparentBackground?: boolean;
}

/** Normalized render settings. */
export interface BlenderRenderSettings {
  readonly device: BlenderCycleDevice;
  readonly samples: number;
  readonly useDenoising: boolean;
  readonly transparentBackground: boolean;
}

/** A scene document as supplied by a caller. */
export interface BlenderSceneDocumentInput {
  /** Defaults to `"blender-scene"`. */
  readonly kind?: typeof BLENDER_SCENE_KIND;
  readonly stage: BlenderStagePreset;
  readonly slots?: BlenderSceneSlots;
  readonly camera: CinematicCameraRigInput;
  readonly renderSettings?: BlenderRenderSettingsInput;
}

/** A validated scene document with the camera rig and settings normalized. */
export interface BlenderSceneDocument {
  readonly kind: typeof BLENDER_SCENE_KIND;
  readonly stage: BlenderStagePreset;
  readonly slots: BlenderSceneSlots;
  readonly camera: CinematicCameraRig;
  readonly renderSettings: BlenderRenderSettings;
}

/** One frame's frozen job handed to the Blender bridge. */
export interface BlenderFrameJob {
  readonly frame: number;
  /** Integer Cycles seed derived from the adapter seed and frame index. */
  readonly seed: number;
  readonly outputPath: string;
  readonly cameraPose: EvaluatedCameraPose;
}

/** Everything one Blender subprocess needs to render its frames. */
export interface BlenderRenderRequest {
  readonly document: BlenderSceneDocument;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly durationInFrames: number;
  readonly frames: readonly BlenderFrameJob[];
  /** Per-call wall-clock budget; defaults to 600 s. */
  readonly timeoutMs?: number;
  /** Cycles thread count; defaults to the engine's configured value. */
  readonly threads?: number;
}

/** A rendered and verified PNG frame. */
export interface BlenderRenderedFrame {
  readonly frame: number;
  /** Canonical `sha256:<64 hex>` hash of the exact PNG bytes. */
  readonly contentHash: ContentHash;
  /** PNG width read back from the IHDR chunk. */
  readonly width: number;
  /** PNG height read back from the IHDR chunk. */
  readonly height: number;
  /** PNG color type read back from the IHDR chunk (2 = RGB, 6 = RGBA). */
  readonly colorType: number;
  /** Raw PNG bytes (never handed to Core; kept for in-process verification). */
  readonly png: Uint8Array;
  /** Absolute path the PNG was written to. */
  readonly outputPath: string;
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** Result of rendering a single still. */
export interface BlenderStillResult {
  readonly frame: BlenderRenderedFrame;
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** Result of rendering an ordered list of frames. */
export interface BlenderFramesResult {
  /** Frames in the order they were requested. */
  readonly frames: readonly BlenderRenderedFrame[];
  /** Range-level diagnostics. */
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** Report of one temp-directory cleanup pass. */
export interface BlenderTempCleanupReport {
  readonly removed: readonly string[];
  readonly failed: readonly { readonly path: string; readonly message: string }[];
  readonly complete: boolean;
}

/**
 * The injectable Blender render engine seam.
 *
 * `createBlenderRenderEngine` is the production implementation that spawns the
 * real `blender` binary. Unit tests can inject a deterministic stub so the
 * adapter's validation, hashing and output mapping are exercised without a
 * Blender install; the integration suite always uses the real binary.
 */
export interface BlenderRenderEngine {
  /** Render and verify every requested frame in one subprocess. */
  renderFrames(request: BlenderRenderRequest): Promise<BlenderFramesResult>;
  /** Temp directories removed by the most recent render call. */
  lastCleanupReport(): BlenderTempCleanupReport;
  /** Release any live resources. */
  dispose(): Promise<void>;
}
