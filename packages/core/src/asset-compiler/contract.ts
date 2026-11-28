// M4-01 Asset Compiler — structured lifecycle & conversion-fidelity contract.
//
// The compiler turns authored animated SVG/CSS engineering assets into the
// closed-schema pure-data `vcg.vector.scene` socket. Every lossy or unsupported
// feature is surfaced as a structured `CompilerCapabilityGap`; the compiler must
// NEVER substitute a generic `sin` bob for CSS keyframes it did not execute.

import type { VectorNodeAnimation, VectorSceneData } from "../vector-scene/contract.js";

/** The asset lifecycle the compiler/fidelity report speaks about. */
export const ASSET_LIFECYCLE_STAGES = [
  "collected",
  "compiled",
  "rendered",
  "verified",
  "reusable",
] as const;
export type AssetLifecycleStage = (typeof ASSET_LIFECYCLE_STAGES)[number];

/** The ten structured conversion-fidelity checks (`CF-01`..`CF-10`). */
export const CONVERSION_FIDELITY_CHECK_IDS = [
  "CF-01",
  "CF-02",
  "CF-03",
  "CF-04",
  "CF-05",
  "CF-06",
  "CF-07",
  "CF-08",
  "CF-09",
  "CF-10",
] as const;
export type ConversionFidelityCheckId = (typeof CONVERSION_FIDELITY_CHECK_IDS)[number];

/**
 * A structured, machine-readable statement of one authored feature the compiler
 * could not execute losslessly. The presence of a gap is the ONLY permitted
 * response to an unsupported feature — silent stripping or generic motion is a
 * fidelity bug.
 */
export interface CompilerCapabilityGap {
  /** Stable machine code, e.g. `svg-filter-unsupported`. */
  readonly code: string;
  /** Human feature label, e.g. `<filter feTurbulence>`. */
  readonly feature: string;
  readonly message: string;
  /** Optional source element id / selector / JSON path. */
  readonly path?: string;
}

export interface ConversionFidelityCheck {
  readonly id: ConversionFidelityCheckId;
  readonly label: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface ConversionFidelityReport {
  readonly assetId?: string;
  readonly stage: AssetLifecycleStage;
  /** Compile frame rate used to convert CSS time to frames. */
  readonly fps: number;
  /** Longest compiled loop / animation duration in frames. */
  readonly frameCount: number;
  readonly capabilityGaps: readonly CompilerCapabilityGap[];
  readonly checks: readonly ConversionFidelityCheck[];
  /** True only when every CF check passes AND no capability gap was emitted. */
  readonly passed: boolean;
}

export interface CompileSvgOptions {
  /** Stable asset id recorded in the fidelity report. */
  readonly assetId?: string;
  /** Frame rate used to convert CSS `s`/`ms` into deterministic frames. */
  readonly fps?: number;
  readonly defaultWidth?: number;
  readonly defaultHeight?: number;
  readonly background?: string;
  readonly backgroundBottom?: string;
}

export interface CompileSvgResult {
  readonly scene: VectorSceneData;
  readonly capabilityGaps: readonly CompilerCapabilityGap[];
  readonly report: ConversionFidelityReport;
  /** Tags removed for security (`script`, `foreignObject`, ...). */
  readonly strippedTags: readonly string[];
  /** Animations attached during compilation, keyed by authored node id. */
  readonly animationsById: Readonly<Record<string, VectorNodeAnimation>>;
}
