// FP26-sequence-assembly-transitions — the frame-pure cross-shot transition
// component (FP09 FrameComponent contract).
//
// Authority:
//   - ACR-FACTORY-FP26-001 (APPROVED 2026-10-15) §6 item 3: "the transition is a
//     frame-pure component inside the host (FrameComponent contract from FP09)".
//   - docs/construction/VM-FACTORY-001/FP26-sequence-assembly-transitions.md §6.
//
// The component is a pure function of (kind, overlap frame index, overlap length).
// It produces the composited RGBA frame for one frame of an overlap region by
// blending the outgoing Shot's frame with the incoming Shot's frame; there is no
// wall clock, no RNG and no network. Determinism is what makes the real-stack
// "transition frames equal the hand computation" fact provable.
import type { FrameComponent, FrameRenderContext } from "../frame-component/contract.js";
import type { TransitionOutKind } from "./boundary.js";
import type { RgbaImage } from "./png.js";

/**
 * The weight of the INCOMING Shot at overlap frame `indexInOverlap`
 * (`0 <= indexInOverlap < overlapFrames`). The returned value is strictly inside
 * `(0, 1)`, so an overlap frame never equals either neighbour exactly — that is
 * the frame fact the node's §10 test asserts.
 *
 * All three kinds are hand-computable closed-form functions:
 *   * `crossfade` — linear ramp `(i + 1) / (K + 1)`;
 *   * `push-left` — quadratic-in ramp `((i + 1) / (K + 1))^2`;
 *   * `whip-pan`  — quadratic-out ramp `1 - (1 - (i + 1) / (K + 1))^2`.
 */
export function transitionOverlapWeight(
  kind: TransitionOutKind,
  indexInOverlap: number,
  overlapFrames: number,
): number {
  if (!Number.isInteger(overlapFrames) || overlapFrames < 1) {
    throw new RangeError(`overlapFrames must be an integer >= 1; got ${String(overlapFrames)}.`);
  }
  if (!Number.isInteger(indexInOverlap) || indexInOverlap < 0 || indexInOverlap >= overlapFrames) {
    throw new RangeError(
      `indexInOverlap must be in [0, ${overlapFrames}); got ${String(indexInOverlap)}.`,
    );
  }
  const t = (indexInOverlap + 1) / (overlapFrames + 1);
  switch (kind) {
    case "crossfade":
      return t;
    case "push-left":
      return t * t;
    case "whip-pan":
      return 1 - (1 - t) * (1 - t);
  }
}

/** Blend two equally sized RGBA images: `out * (1 - w) + in * w`, rounded. */
export function blendRgbaFrames(
  outgoing: RgbaImage,
  incoming: RgbaImage,
  weight: number,
): RgbaImage {
  if (outgoing.width !== incoming.width || outgoing.height !== incoming.height) {
    throw new RangeError(
      `transition frames differ in size: ${outgoing.width}x${outgoing.height} vs ${incoming.width}x${incoming.height}.`,
    );
  }
  if (!(weight >= 0 && weight <= 1)) {
    throw new RangeError(`blend weight must be in [0, 1]; got ${String(weight)}.`);
  }
  const rgba = new Uint8Array(outgoing.rgba.length);
  for (let i = 0; i < rgba.length; i += 1) {
    const out = outgoing.rgba[i] as number;
    const inc = incoming.rgba[i] as number;
    rgba[i] = Math.round(out * (1 - weight) + inc * weight);
  }
  return { width: outgoing.width, height: outgoing.height, rgba };
}

/** Horizontal pixel-shift push-left composite (pure, deterministic RGBA math). */
function pushLeftRgbaFrames(outgoing: RgbaImage, incoming: RgbaImage, weight: number): RgbaImage {
  const { width, height } = outgoing;
  const rgba = new Uint8Array(outgoing.rgba.length);
  const shift = Math.max(1, Math.min(width - 1, Math.round(weight * width)));
  const splitX = width - shift;
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      const dst = (rowOff + x) * 4;
      if (x < splitX) {
        const src = (rowOff + (x + shift)) * 4;
        rgba[dst] = outgoing.rgba[src]!;
        rgba[dst + 1] = outgoing.rgba[src + 1]!;
        rgba[dst + 2] = outgoing.rgba[src + 2]!;
        rgba[dst + 3] = outgoing.rgba[src + 3]!;
      } else {
        const src = (rowOff + (x - splitX)) * 4;
        rgba[dst] = incoming.rgba[src]!;
        rgba[dst + 1] = incoming.rgba[src + 1]!;
        rgba[dst + 2] = incoming.rgba[src + 2]!;
        rgba[dst + 3] = incoming.rgba[src + 3]!;
      }
    }
  }
  return { width, height, rgba };
}

/** Deterministic 5-tap horizontal directional motion blur for whip-pan transitions. */
function whipPanRgbaFrames(outgoing: RgbaImage, incoming: RgbaImage, weight: number): RgbaImage {
  const base = pushLeftRgbaFrames(outgoing, incoming, weight);
  const { width, height } = base;
  // Velocity peaks at weight = 0.5 -> blur radius scales up to 8% of frame width (at least 1px)
  const velocity = 4 * weight * (1 - weight);
  const radius = Math.max(1, Math.round(velocity * Math.min(24, Math.max(2, width * 0.06))));
  const rgba = new Uint8Array(base.rgba.length);
  const offsets = [-radius, -Math.round(radius / 2), 0, Math.round(radius / 2), radius];
  const weights = [0.12, 0.22, 0.32, 0.22, 0.12];

  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < offsets.length; k += 1) {
        const sx = Math.max(0, Math.min(width - 1, x + offsets[k]!));
        const src = (rowOff + sx) * 4;
        const w = weights[k]!;
        r += base.rgba[src]! * w;
        g += base.rgba[src + 1]! * w;
        b += base.rgba[src + 2]! * w;
        a += base.rgba[src + 3]! * w;
      }
      const dst = (rowOff + x) * 4;
      rgba[dst] = Math.round(r);
      rgba[dst + 1] = Math.round(g);
      rgba[dst + 2] = Math.round(b);
      rgba[dst + 3] = Math.round(a);
    }
  }
  return { width, height, rgba };
}

/**
 * The pure composited frame for one overlap position: the frame-pure transition
 * fact the assembly applies and the real-stack test hand-checks.
 */
export function composeTransitionFrame(
  kind: TransitionOutKind,
  indexInOverlap: number,
  overlapFrames: number,
  outgoing: RgbaImage,
  incoming: RgbaImage,
): RgbaImage {
  if (outgoing.width !== incoming.width || outgoing.height !== incoming.height) {
    throw new RangeError(
      `transition frames differ in size: ${outgoing.width}x${outgoing.height} vs ${incoming.width}x${incoming.height}.`,
    );
  }
  const weight = transitionOverlapWeight(kind, indexInOverlap, overlapFrames);
  if (kind === "push-left" && outgoing.width >= 2) {
    return pushLeftRgbaFrames(outgoing, incoming, weight);
  }
  if (kind === "whip-pan" && outgoing.width >= 2) {
    return whipPanRgbaFrames(outgoing, incoming, weight);
  }
  return blendRgbaFrames(outgoing, incoming, weight);
}

/** The typed parameters of the transition component (never model-authored code). */
export interface CrossShotTransitionProps {
  readonly kind: TransitionOutKind;
  readonly overlapFrames: number;
  readonly outgoing: RgbaImage;
  readonly incoming: RgbaImage;
}

/** The pure frame plan the component returns for rendering one overlap frame. */
export interface CrossShotTransitionPlan {
  readonly kind: TransitionOutKind;
  readonly indexInOverlap: number;
  readonly overlapFrames: number;
  readonly incomingWeight: number;
}

/**
 * A frame-pure transition component conforming to the FP09 {@link FrameComponent}
 * contract. It draws only from the host-provided virtual clock / seed fields (it
 * needs none of them), so it is a pure function of its props.
 */
export const crossShotTransitionComponent: FrameComponent<CrossShotTransitionProps> = {
  id: "sequence.cross-shot-transition",
  version: "1.0.0",
  render(context: FrameRenderContext<CrossShotTransitionProps>): CrossShotTransitionPlan {
    const { kind, overlapFrames } = context.props;
    const indexInOverlap = context.frame;
    return {
      kind,
      indexInOverlap,
      overlapFrames,
      incomingWeight: transitionOverlapWeight(kind, indexInOverlap, overlapFrames),
    };
  },
  readiness(): { readonly ready: boolean; readonly pending: readonly string[] } {
    return { ready: true, pending: [] };
  },
};
