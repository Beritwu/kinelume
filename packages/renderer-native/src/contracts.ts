// M1-01 Native Chrome CDP Renderer — shared contracts and pinned constants.
//
// Sources of truth:
//   - docs/construction/VM-ECOSYSTEM-V2/M1-01-renderer-native.md §1–§4.
//   - packages/core/src/renderer-adapter/contract.ts (the unified
//     `RendererAdapter` contract reused verbatim by ./native-adapter.ts).
//   - packages/browser-runtime/src/frame-clock/contract.ts (N04-01 frame
//     addressing; `FrameClockConfig` is reused, never redefined).
//   - packages/browser-runtime/src/seeded-random/contract.ts (N04-02 seed).
//
// This module fixes only the shapes exchanged inside this package: the render
// engine seam, the host document handle and the still/frame results. It reuses
// the N04 frame-clock, seed and diagnostic types and the N05-01 output types.

import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import type { AdapterSeed, ContentHash } from "@motion/core/renderer-adapter";

/** The frozen renderer id recorded in every adapter output. */
export const NATIVE_RENDERER_ID = "native-chrome-cdp";

/** Compile-time union of the renderer id. */
export type NativeRendererId = typeof NATIVE_RENDERER_ID;

/** The pinned renderer version recorded in every adapter output. */
export const NATIVE_RENDERER_VERSION = "1.0.0";

/** Compile-time union of the renderer version. */
export type NativeRendererVersion = typeof NATIVE_RENDERER_VERSION;

/** The executable document kind this renderer accepts. */
export const NATIVE_COMPOSITION_KIND = "native-composition";

/** The document version the native host composition is admitted as. */
export const NATIVE_COMPOSITION_VERSION = "1";

/** Media type of every still/frame this renderer emits. */
export const NATIVE_FRAME_FORMAT = "png";

/** Default number of concurrent capture tabs. */
export const DEFAULT_NATIVE_CONCURRENCY = 2;

/** Default ceiling on frames per capture call. */
export const DEFAULT_NATIVE_MAX_FRAMES = 10_000;

/** Default per-render wall-clock budget. */
export const DEFAULT_NATIVE_TIMEOUT_MS = 600_000;

/**
 * A content-addressed host document the native renderer can execute.
 *
 * `ref` is the opaque `sha256:` handle of the admitted document in the CAS
 * (ARCHITECTURE.md §2.3 AI-11). `entryPoint` is the already-materialized local
 * path of a module whose default export (or named `Root`/`Composition` export)
 * is the React scene component. The renderer bundles it; it never synthesizes
 * or evaluates inline code.
 */
export interface NativeCompositionDocument {
  readonly kind: typeof NATIVE_COMPOSITION_KIND;
  readonly ref: ContentHash;
  readonly entryPoint: string;
  /**
   * Optional deterministic input properties handed to the scene component.
   * Opaque to the renderer and serialized verbatim into the host document.
   */
  readonly inputProps?: Readonly<Record<string, unknown>>;
}

/** Options shared by every capture call. */
export interface NativeRenderOptions {
  /** Fixed framing/clock configuration (N04-01, reused). */
  readonly config: FrameClockConfig;
  /** Explicit PRNG seed (N04-02 semantics). */
  readonly seed: AdapterSeed;
  /**
   * Locked output directory. When provided, captured PNGs are written there
   * (and nowhere else); when omitted the capture is in-memory only.
   */
  readonly outputDir?: string;
  /** Number of concurrent capture tabs; defaults to 2. */
  readonly concurrency?: number;
  /** Per-call wall-clock budget; defaults to 600 s. */
  readonly timeoutMs?: number;
}

/** A single captured PNG frame. */
export interface NativeFrameCapture {
  readonly frame: number;
  /** Canonical `sha256:<64 hex>` hash of the exact PNG bytes. */
  readonly contentHash: ContentHash;
  /** PNG width read back from the IHDR chunk. */
  readonly width: number;
  /** PNG height read back from the IHDR chunk. */
  readonly height: number;
  /** Raw PNG bytes (never handed to Core; kept for in-process verification). */
  readonly png: Uint8Array;
  /** Absolute path the PNG was written to, when an output directory was given. */
  readonly outputPath?: string;
  /** Per-frame diagnostics (page errors, capture warnings). */
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** Result of capturing one still frame. */
export interface NativeStillResult {
  readonly frame: number;
  readonly contentHash: ContentHash;
  readonly width: number;
  readonly height: number;
  readonly png: Uint8Array;
  readonly outputPath?: string;
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** Result of capturing an ordered list of frames. */
export interface NativeFramesResult {
  /** Frames in the order they were requested. */
  readonly frames: readonly NativeFrameCapture[];
  /** Range-level diagnostics. */
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** Request for a single still capture. */
export interface NativeStillRequest {
  readonly document: NativeCompositionDocument;
  readonly frame: number;
  readonly options: NativeRenderOptions;
  /** Optional exact destination file; must stay inside `options.outputDir`. */
  readonly outputPath?: string;
}

/** Request for an ordered multi-frame capture. */
export interface NativeFramesRequest {
  readonly document: NativeCompositionDocument;
  readonly frames: readonly number[];
  readonly options: NativeRenderOptions;
}

/** Report of one temp-directory cleanup pass. */
export interface NativeTempCleanupReport {
  /** Directories that were successfully removed. */
  readonly removed: readonly string[];
  /** Directories that could not be removed, with the failure message. */
  readonly failed: readonly { readonly path: string; readonly message: string }[];
  /** True only when nothing failed. */
  readonly complete: boolean;
}

/**
 * The injectable native render engine seam.
 *
 * `createNativeCdpRenderEngine` is the production implementation; unit tests
 * inject a deterministic in-memory engine so the adapter's hashing, path
 * locking and output mapping can be exercised without launching Chrome.
 */
export interface NativeRenderEngine {
  /** Capture exactly one frame and return its bytes, hash and dimensions. */
  captureStill(request: NativeStillRequest): Promise<NativeStillResult>;
  /**
   * Capture an ordered list of frames. The result preserves the requested
   * order, which is what makes random-seek determinism observable.
   */
  captureFrames(request: NativeFramesRequest): Promise<NativeFramesResult>;
  /** Temp directories removed by the most recent capture call. */
  lastCleanupReport(): NativeTempCleanupReport;
  /** Release any live browser/process resources. */
  dispose(): Promise<void>;
}
