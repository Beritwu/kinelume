// FP08-capability-measurable-semantics — the real-stack acceptance test.
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP08-capability-measurable-semantics.md §10/§11.
//   - docs/construction/architecture-changes/ACR-FACTORY-FP08-001.md §6 item 1
//     (a measurable-assertion template per wired family) and §6 item 3 (the time
//     rule consumed as the effect's frame range).
//
// Env-gated on `REMOTION_E2E=1` (like the FP07/FP09/FP10/FP11 suites) because it
// drives the REAL Chrome native CDP stack through the REAL shipped document and
// the REAL FP07 effect seam (resolveCapabilityEffects + the native effect
// module). It closes the FP08 fact: invocations A, B, C render PAIRWISE DISTINCT
// frames AND each render satisfies its MEASURED assertion (a scale ratio, a
// horizontal centroid displacement, or a luminance delta) from the
// capability-owned templates in `@motion/capability-runtime`. Nothing here is
// mock: the frames are produced by the production adapter and measured from the
// decoded PNG pixels.
//
// Run ALONE (node §10): REMOTION_E2E=1 + KINOCUT_BIN.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assertionAnchorFor, type FamilyAssertionAnchor } from "@motion/capability-runtime";
import {
  CORE_HOST_ID,
  createEffectModuleRegistry,
  resolveCapabilityEffects,
  type CapabilityInvocationLike,
} from "@motion/core";
import type { FramesAdapterOutput } from "@motion/core/renderer-adapter";
import { meanFrameLuminance } from "@motion/measurement-producers";
import {
  createDefaultNativeHostDocument,
  createNativeCapabilityEffectModule,
  createNativeRendererAdapter,
  nativeFrameFileName,
} from "@motion/renderer-native";
import { decodePngRgba, type DecodedPng } from "@motion/renderer-native/testing/png";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const enabled = process.env["REMOTION_E2E"] === "1";

const CONFIG = { fps: 25, durationInFrames: 8, width: 320, height: 240 } as const;
const SEED = 7;
const LAST_FRAME = CONFIG.durationInFrames - 1;

const registry = createEffectModuleRegistry([
  createNativeCapabilityEffectModule({ bindingId: CORE_HOST_ID }),
]);

interface RenderedCase {
  readonly label: string;
  readonly frameHashes: readonly string[];
  readonly paramsHashes: readonly string[];
  readonly frames: readonly DecodedPng[];
}

/** The normalized invocation for one family variant. */
function invocation(
  capabilityId: string,
  paramName: "direction" | "style",
  variant: string,
): CapabilityInvocationLike {
  return {
    capabilityId,
    version: "1.0.0",
    params: { [paramName]: variant, durationInFrames: CONFIG.durationInFrames },
    time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
  };
}

/** The subject bounding box measured from the white square on the background. */
interface SubjectBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly centroidX: number;
  readonly width: number;
}

/** Threshold the white subject out of the saturated background and measure it. */
function subjectBounds(image: DecodedPng): SubjectBounds {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = -1;
  let count = 0;
  let sumX = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const at = (y * image.width + x) * 4;
      const r = image.rgba[at] as number;
      const g = image.rgba[at + 1] as number;
      const b = image.rgba[at + 2] as number;
      if (r >= 200 && g >= 200 && b >= 200) {
        count += 1;
        sumX += x;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  if (count === 0) {
    throw new Error("no subject pixels found (the composition rendered no white subject)");
  }
  return { minX, maxX, centroidX: sumX / count, width: maxX - minX + 1 };
}

function anchorOrThrow(capabilityId: string, variant: string): FamilyAssertionAnchor {
  const anchor = assertionAnchorFor(capabilityId, variant);
  if (anchor === undefined) {
    throw new Error(`no assertion anchor for ${capabilityId}.${variant}`);
  }
  return anchor;
}

let root: string;
let outputRoot: string;
let adapter: ReturnType<typeof createNativeRendererAdapter>;

async function renderCase(
  label: string,
  invocations: readonly CapabilityInvocationLike[],
): Promise<RenderedCase> {
  const resolved = resolveCapabilityEffects({
    invocations,
    bindingId: CORE_HOST_ID,
    registry,
  });
  const output = (await adapter.renderRange(0, CONFIG.durationInFrames, {
    config: CONFIG,
    seed: SEED,
    effectInputProps: resolved.inputProps,
  })) as FramesAdapterOutput;

  const ordered = [...output.frames].sort((a, b) => a.frame - b.frame);
  const frameDir = join(outputRoot, `frames-${0}-${CONFIG.durationInFrames}`);
  return {
    label,
    frameHashes: ordered.map((frame) => frame.contentHash),
    paramsHashes: resolved.capabilityParamsHashes,
    frames: ordered.map((frame) =>
      decodePngRgba(readFileSync(join(frameDir, nativeFrameFileName(frame.frame)))),
    ),
  };
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "fp08-measurable-"));
  outputRoot = join(root, "render-output");
  mkdirSync(outputRoot, { recursive: true });
  adapter = createNativeRendererAdapter({
    outputRoot,
    document: createDefaultNativeHostDocument(),
  });
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!enabled)("FP08 real Chrome + native CDP measurable semantics", () => {
  it("invocations A/B/C render pairwise-distinct frames and each satisfies its measured assertion", async () => {
    const baseline = await renderCase("baseline", []);
    const push = await renderCase("push", [invocation("camera.move", "direction", "push")]);
    const pull = await renderCase("pull", [invocation("camera.move", "direction", "pull")]);
    const orbit = await renderCase("orbit", [invocation("camera.move", "direction", "orbit")]);

    // §10/§11: A, B, C differ from the baseline and from each other.
    const cases = [baseline, push, pull, orbit];
    const joined = cases.map((c) => c.frameHashes.join(","));
    for (let i = 0; i < joined.length; i += 1) {
      for (let j = i + 1; j < joined.length; j += 1) {
        expect(joined[i], `frame hashes ${cases[i]?.label}/${cases[j]?.label}`).not.toBe(joined[j]);
      }
    }
    for (const c of cases) {
      expect(c.frameHashes).toHaveLength(CONFIG.durationInFrames);
      for (const hash of c.frameHashes) {
        expect(hash).toMatch(/^sha256:[0-9a-f]{64}$/);
      }
    }

    // Measured anchors.
    const pushFirst = subjectBounds(push.frames[0] as DecodedPng);
    const pushLast = subjectBounds(push.frames[LAST_FRAME] as DecodedPng);
    const pullFirst = subjectBounds(pull.frames[0] as DecodedPng);
    const pullLast = subjectBounds(pull.frames[LAST_FRAME] as DecodedPng);
    const orbitFirst = subjectBounds(orbit.frames[0] as DecodedPng);
    const orbitLast = subjectBounds(orbit.frames[LAST_FRAME] as DecodedPng);

    const pushRatio = pushLast.width / pushFirst.width;
    const pullRatio = pullFirst.width / pullLast.width;
    const orbitDisplacement = orbitLast.centroidX - orbitFirst.centroidX;
    // The baseline subject must not move (no invocation ⇒ no camera transform).
    const baselineFirst = subjectBounds(baseline.frames[0] as DecodedPng);
    const baselineLast = subjectBounds(baseline.frames[LAST_FRAME] as DecodedPng);

    const pushAnchor = anchorOrThrow("camera.move", "push");
    const pullAnchor = anchorOrThrow("camera.move", "pull");
    const orbitAnchor = anchorOrThrow("camera.move", "orbit");
    expect(pushRatio).toBeGreaterThanOrEqual(pushAnchor.minValue);
    expect(pullRatio).toBeGreaterThanOrEqual(pullAnchor.minValue);
    expect(orbitDisplacement).toBeGreaterThanOrEqual(orbitAnchor.minValue);
    expect(baselineLast.centroidX - baselineFirst.centroidX).toBeLessThan(1);

    // FP51 §6 item 6(b) / §10 test 16 — no-op control. `camera.move push` with
    // `amount: 0` is a GEOMETRIC identity (`scale = 1 + amount*progress = 1`) but
    // its params still fold into the page hue, so its frame hashes differ from the
    // baseline. It therefore satisfies "frame hashes differ" — the PRECONDITION
    // the A/B/C block checks — through the hue fold alone, and it FAILS the
    // geometric anchors. "hashes differ" is a precondition, not evidence.
    const noop = await renderCase("noop", [
      {
        capabilityId: "camera.move",
        version: "1.0.0",
        params: { direction: "push", amount: 0, durationInFrames: CONFIG.durationInFrames },
        time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
      },
    ]);
    expect(noop.frameHashes.join(",")).not.toBe(baseline.frameHashes.join(","));
    const noopFirst = subjectBounds(noop.frames[0] as DecodedPng);
    const noopLast = subjectBounds(noop.frames[LAST_FRAME] as DecodedPng);
    const noopPushRatio = noopLast.width / noopFirst.width;
    const noopOrbitDisplacement = noopLast.centroidX - noopFirst.centroidX;
    // The same predicate that ACCEPTS the real push REJECTS the no-op control.
    expect(noopPushRatio).toBeLessThan(pushAnchor.minValue);
    expect(Math.abs(noopOrbitDisplacement)).toBeLessThan(orbitAnchor.minValue);

    // transition: a measured luminance change across the range.
    const fade = await renderCase("fade", [invocation("transition", "style", "fade")]);
    const fadeAnchor = anchorOrThrow("transition", "fade");
    const fadeLumaFirst = meanFrameLuminance((fade.frames[0] as DecodedPng).rgba);
    const fadeLumaLast = meanFrameLuminance((fade.frames[LAST_FRAME] as DecodedPng).rgba);
    const fadeDelta = fadeLumaLast - fadeLumaFirst;
    expect(fadeDelta).toBeGreaterThanOrEqual(fadeAnchor.minValue);
    expect(fade.frameHashes.join(",")).not.toBe(baseline.frameHashes.join(","));

    process.stdout.write(
      `[FP08-E2E] ${JSON.stringify({
        compositionId: CORE_HOST_ID,
        composition: CONFIG,
        measured: {
          pushScaleRatio: Number(pushRatio.toFixed(4)),
          pullScaleRatio: Number(pullRatio.toFixed(4)),
          orbitCentroidDisplacementPx: Number(orbitDisplacement.toFixed(2)),
          fadeLumaDelta: Number(fadeDelta.toFixed(4)),
          baselineCentroidDriftPx: Number(
            (baselineLast.centroidX - baselineFirst.centroidX).toFixed(3),
          ),
          // FP51 no-op control: hashes differ (hue fold) but the push/orbit
          // geometric anchors are NOT satisfied.
          noopHashesDifferFromBaseline:
            noop.frameHashes.join(",") !== baseline.frameHashes.join(","),
          noopPushScaleRatio: Number(noopPushRatio.toFixed(4)),
          noopOrbitCentroidDisplacementPx: Number(noopOrbitDisplacement.toFixed(2)),
        },
        anchors: {
          pushScaleRatioMin: pushAnchor.minValue,
          pullScaleRatioMin: pullAnchor.minValue,
          orbitCentroidDisplacementMinPx: orbitAnchor.minValue,
          fadeLumaDeltaMin: fadeAnchor.minValue,
        },
        paramsHashes: {
          push: push.paramsHashes[0],
          pull: pull.paramsHashes[0],
          orbit: orbit.paramsHashes[0],
        },
      })}\n`,
    );
  }, 900_000);
});
