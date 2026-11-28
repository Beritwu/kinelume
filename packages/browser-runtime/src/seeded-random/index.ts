// N04-02 Seeded Random Contract — public subpath barrel for
// `@motion/browser-runtime/seeded-random`.
export type { SeededRandom, SeededRandomFactory } from "./contract.js";
export { createSeededRandom, normalizeSeed } from "./impl.js";
export { runSeededRandomConformanceSuite, SeededRandomConformanceError } from "./conformance.js";
export type {
  SeededRandomConformanceCheck,
  SeededRandomConformanceOptions,
  SeededRandomConformanceReport,
} from "./conformance.js";
