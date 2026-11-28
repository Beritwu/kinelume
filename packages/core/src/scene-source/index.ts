// @motion/core/scene-source — public entry (FP10-component-fold-in-canvas-p5-svg-gsap).
//
// The scene-source registry and fail-closed gate (ACR-VL-07 within
// ACR-FACTORY-C-HOST-001). Consumers: the Canvas component wrapper and the
// `packages/renderer-canvas` host page on both the Node and browser sides.
//
// Renderer-free and dependency-free (ARCHITECTURE.md §9): `@motion/core` imports
// no concrete renderer package, and this module imports no renderer either.
export { contentAddressOf, sha256Hex, sha256HexOfBytes, utf8Bytes } from "./sha256.js";
export {
  SCENE_SOURCE_GATE_ERROR_CODES,
  SceneSourceGateError,
  createSceneSourceRegistry,
  requireRegisteredSceneSource,
} from "./registry.js";
export type {
  SceneSourceEntry,
  SceneSourceEntryInput,
  SceneSourceGateErrorCode,
  SceneSourceRegistry,
} from "./registry.js";
