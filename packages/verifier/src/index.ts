// @motion/verifier — package root aggregate.
//
// N06-01: the Check Registry (AI-14) — schema, validate-fail-closed, and the
// query API. N06-02 adds the deterministic delivery QA gate (fail-closed spec
// checks D1-D13 + the M8/M11 safety red lines). N06-03 adds the advisory motion
// QA measurement layer (M1-M7/M9/M10/M12 + P1/P2/P3/P5/P10). N06-04 adds intent-
// manifest advisory gating. N06-05 adds the P11 contact-sheet generator.
export * from "./registry/index.js";
export * from "./gates/delivery-container/index.js";
export * from "./gates/caption-delivery/index.js";
export * from "./gates/license-delivery/index.js";
export * from "./gates/motion-safety/index.js";
export * from "./measurement/motion/index.js";
export * from "./measurement/perceptual/index.js";
export * from "./intent-manifest/index.js";
export * from "./contact-sheet/index.js";
export * from "./evidence-artifacts/index.js";
// FP17-independent-review-channel: the Review Bundle + VisualFinding contracts
// (evidence-only, advisory-only) consumed by the Core review channel.
export * from "./review/index.js";
