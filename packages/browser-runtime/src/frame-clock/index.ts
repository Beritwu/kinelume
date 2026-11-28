/**
 * N04-01 Frame Clock Contract — public `@motion/browser-runtime/frame-clock` entry.
 *
 * Re-exports the renderer-neutral contract types plus the reusable conformance
 * suite. N04-05/N04-06 (Canvas adapters) and N05 adapters import the contract
 * shape from here; they must not define a parallel frame-clock type
 * (see N04-01 §9).
 */

export {
  FrameClockError,
  isFrameInRange,
  isPositiveInteger,
  validateFrameClockConfig,
} from "./contract.js";
export type { FrameClock, FrameClockConfig, FrameClockErrorCode } from "./contract.js";
export { checkFrameClockConformance, runFrameClockConformanceSuite } from "./conformance.js";
export type { FrameClockConformanceFinding, FrameClockConformanceOptions } from "./conformance.js";
