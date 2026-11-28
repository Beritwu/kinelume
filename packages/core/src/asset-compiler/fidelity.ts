// M4-01 Asset Compiler — structured conversion-fidelity report builder.
//
// Pure data-in/data-out: the compiler records bounded counters plus the
// capability gaps it surfaced, and this module turns them into the ten
// `CF-01`..`CF-10` checks. A report whose `passed` is true is a lossless
// conversion claim: zero gaps and every check satisfied.

import { validateVectorSceneData, type VectorSceneData } from "../vector-scene/contract.js";
import type {
  CompilerCapabilityGap,
  ConversionFidelityCheck,
  ConversionFidelityReport,
} from "./contract.js";

/** Internal counters the SVG compiler fills while it walks the document. */
export interface CompilerStats {
  varsTotal: number;
  varsUnresolved: number;
  defsExpected: number;
  defsCompiled: number;
  nodesExpected: number;
  nodesCompiled: number;
  staticTransformsExpected: number;
  staticTransformsCompiled: number;
  animationsExpected: number;
  animationsCompiled: number;
  timingSignalsExpected: number;
  timingSignalsEncoded: number;
  paintExpected: number;
  paintCompiled: number;
}

export function emptyCompilerStats(): CompilerStats {
  return {
    varsTotal: 0,
    varsUnresolved: 0,
    defsExpected: 0,
    defsCompiled: 0,
    nodesExpected: 0,
    nodesCompiled: 0,
    staticTransformsExpected: 0,
    staticTransformsCompiled: 0,
    animationsExpected: 0,
    animationsCompiled: 0,
    timingSignalsExpected: 0,
    timingSignalsEncoded: 0,
    paintExpected: 0,
    paintCompiled: 0,
  };
}

/** Longest animation/loop duration in the compiled scene, in frames. */
export function sceneDurationFrames(scene: VectorSceneData): number {
  let max = 0;
  const visit = (nodes: readonly { animate?: { loopFrames?: number } }[]): void => {
    for (const node of nodes) {
      const loop = node.animate?.loopFrames;
      if (loop !== undefined && loop > max) max = loop;
      const children = (node as { children?: readonly never[] }).children;
      if (Array.isArray(children)) visit(children);
    }
  };
  visit(scene.nodes);
  for (const def of scene.defs ?? []) {
    if (Array.isArray(def.children)) visit(def.children);
    if (def.node !== undefined) visit([def.node]);
  }
  return max;
}

function check(
  id: ConversionFidelityCheck["id"],
  label: string,
  passed: boolean,
  detail: string,
): ConversionFidelityCheck {
  return { id, label, passed, detail };
}

/** Build the `CF-01`..`CF-10` report from compiler counters + scene. */
export function buildConversionFidelityReport(input: {
  readonly assetId?: string;
  readonly scene: VectorSceneData;
  readonly capabilityGaps: readonly CompilerCapabilityGap[];
  readonly stats: CompilerStats;
  readonly fps: number;
}): ConversionFidelityReport {
  const { scene, capabilityGaps: gaps, stats, fps } = input;
  const validation = validateVectorSceneData(scene);
  const checks: ConversionFidelityCheck[] = [
    check(
      "CF-01",
      "viewBox dimensions preserved",
      scene.viewBoxWidth > 0 && scene.viewBoxHeight > 0,
      `${scene.viewBoxWidth}x${scene.viewBoxHeight}`,
    ),
    check(
      "CF-02",
      "CSS custom properties resolved",
      stats.varsUnresolved === 0,
      `${stats.varsTotal - stats.varsUnresolved}/${stats.varsTotal} var() resolved`,
    ),
    check(
      "CF-03",
      "every authored element compiled",
      stats.nodesCompiled === stats.nodesExpected,
      `${stats.nodesCompiled}/${stats.nodesExpected} nodes`,
    ),
    check(
      "CF-04",
      "defs (gradients/clipPath/mask/reusable) preserved",
      stats.defsCompiled === stats.defsExpected,
      `${stats.defsCompiled}/${stats.defsExpected} defs`,
    ),
    check(
      "CF-05",
      "static transforms preserved",
      stats.staticTransformsCompiled === stats.staticTransformsExpected,
      `${stats.staticTransformsCompiled}/${stats.staticTransformsExpected} staticTransform`,
    ),
    check(
      "CF-06",
      "CSS keyframes compiled to deterministic tracks",
      stats.animationsCompiled === stats.animationsExpected,
      `${stats.animationsCompiled}/${stats.animationsExpected} animations`,
    ),
    check(
      "CF-07",
      "timing (delay/direction/loop/easing) encoded",
      stats.timingSignalsEncoded === stats.timingSignalsExpected,
      `${stats.timingSignalsEncoded}/${stats.timingSignalsExpected} timing signals`,
    ),
    check(
      "CF-08",
      "paint & stroke fidelity encoded",
      stats.paintCompiled === stats.paintExpected,
      `${stats.paintCompiled}/${stats.paintExpected} paint/stroke properties`,
    ),
    check(
      "CF-09",
      "unsupported features surfaced (no silent substitution)",
      gaps.every((gap) => gap.code.length > 0 && gap.message.length > 0),
      gaps.length === 0 ? "no capability gaps" : `${gaps.length} capability gaps surfaced`,
    ),
    check(
      "CF-10",
      "compiled scene passes closed-schema validation",
      validation.valid,
      validation.valid
        ? "valid"
        : validation.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; "),
    ),
  ];
  const passed = gaps.length === 0 && checks.every((entry) => entry.passed);
  return {
    ...(input.assetId !== undefined ? { assetId: input.assetId } : {}),
    stage: "compiled",
    fps,
    frameCount: sceneDurationFrames(scene),
    capabilityGaps: Object.freeze([...gaps]),
    checks: Object.freeze(checks),
    passed,
  };
}
