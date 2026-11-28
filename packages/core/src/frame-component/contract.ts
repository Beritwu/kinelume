// FP09-single-remotion-host — the FrameComponent contract (ACR-FACTORY-C-HOST-001
// §6 item 1; node document §6 "component contract" and §9 "Interfaces").
//
// Remotion is the single browser composition host; Canvas, p5, SVG, GSAP and
// Three.js become frame-pure COMPONENTS registered inside it. This module fixes
// the contract every such component must satisfy so a render is a pure function
// of (time, frame, seed, params):
//
//   * VIRTUAL CLOCK — the host hands the component `time` (seconds) and `frame`
//     (integer frame index). The component must derive everything from these,
//     never from a wall clock (`Date.now`, `performance.now`, `new Date`).
//   * SEEDED RNG — determinism comes from the host-provided `rng`, never from
//     `Math.random`.
//   * READINESS SIGNAL — a component declares whether its resources are ready
//     before the host renders it.
//   * NO NETWORK — a component performs no `fetch`/XHR/WebSocket/EventSource.
//
// This module holds the CONTRACT and a pure, deterministic source validator plus
// a runtime purity guard (./validate.js). It defines no rendering logic, imports
// no renderer package (ARCHITECTURE.md §9) and never evaluates component source
// (I-1/I-9): validation is a static, structural check.

/**
 * Stable violation codes emitted by the FrameComponent validator and the runtime
 * purity guard. A violation is a structured refusal, never a silent fallback.
 */
export const FRAME_COMPONENT_VIOLATION_CODES = [
  /** Wall-clock read (`Date.now`, `performance.now`, `new Date`, `Date()`). */
  "FRAME_COMPONENT_WALL_CLOCK",
  /** Non-deterministic RNG (`Math.random`). */
  "FRAME_COMPONENT_NONDETERMINISTIC_RNG",
  /** Network access (`fetch`, XMLHttpRequest, WebSocket, EventSource, sendBeacon). */
  "FRAME_COMPONENT_NETWORK",
  /** The component declared its resources are not ready. */
  "FRAME_COMPONENT_NOT_READY",
  /** The component source is not a valid frame-pure component module. */
  "FRAME_COMPONENT_INVALID_SOURCE",
  /** The component threw while rendering for a reason other than a purity breach. */
  "FRAME_COMPONENT_THREW",
] as const;

/** One member of {@link FRAME_COMPONENT_VIOLATION_CODES}. */
export type FrameComponentViolationCode = (typeof FRAME_COMPONENT_VIOLATION_CODES)[number];

/** A structured frame-purity violation: a code plus a human-readable detail. */
export interface FrameComponentViolation {
  readonly code: FrameComponentViolationCode;
  readonly message: string;
}

/** The result of statically validating a component source. */
export interface FrameComponentValidation {
  readonly ok: boolean;
  readonly violations: readonly FrameComponentViolation[];
}

/**
 * Structured, fail-closed error raised when a component source fails static
 * validation or when a component breaches frame purity at runtime.
 */
export class FrameComponentError extends Error {
  public readonly violation: FrameComponentViolation;

  public constructor(violation: FrameComponentViolation, options?: { readonly cause?: unknown }) {
    super(`${violation.code}: ${violation.message}`, options);
    this.name = "FrameComponentError";
    this.violation = violation;
  }
}

/**
 * The host-provided seeded pseudo-random generator.
 *
 * A component MUST draw every random value from this object; the host constructs
 * it deterministically from the render seed (see {@link import("./rng.js").createSeededRng}).
 */
export interface FrameComponentRng {
  /** The integer seed this generator was created from. */
  readonly seed: number;
  /** The next deterministic value in `[0, 1)`. */
  next(): number;
}

/**
 * The virtual-clock render context handed to a component.
 *
 * Every field is derived from the render configuration and seed, so a component
 * that reads only these fields is a pure function of its inputs.
 */
export interface FrameRenderContext<TProps = unknown> {
  /** Virtual time in seconds: `frame / fps`. */
  readonly time: number;
  /** Integer frame index within `[0, durationInFrames)`. */
  readonly frame: number;
  /** Frames per second of the composition. */
  readonly fps: number;
  /** The explicit integer render seed. */
  readonly seed: number;
  /** Deterministic seeded RNG constructed from {@link seed}. */
  readonly rng: FrameComponentRng;
  /** Typed component parameters (never model-authored code: I-1/I-2). */
  readonly props: TProps;
}

/** A component's self-declared resource-readiness signal. */
export interface FrameComponentReadiness {
  readonly ready: boolean;
  /** Human-readable names of resources still pending when `ready` is false. */
  readonly pending: readonly string[];
}

/**
 * A frame-pure component registered inside the single Remotion host.
 *
 * `render` MUST be a pure function of {@link FrameRenderContext}; it returns an
 * opaque node the host materializes (a React element in the Remotion host). The
 * host runs it through {@link import("./validate.js").runFrameComponent}, which
 * enforces the readiness signal and installs the runtime purity guard.
 */
export interface FrameComponent<TProps = unknown> {
  /** Stable component id (flat token: no separators/traversal). */
  readonly id: string;
  /** Component version; part of the AI-09 selection identity and the AI-11 key. */
  readonly version: string;
  /** Pure, deterministic render from the virtual-clock context. */
  render(context: FrameRenderContext<TProps>): unknown;
  /** Whether the component's resources are ready to render this frame. */
  readiness(context: FrameRenderContext<TProps>): FrameComponentReadiness;
}
