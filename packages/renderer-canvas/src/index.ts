export {
  assertChromeVersionLocked,
  ChromeVersionLockError,
  getLockedChromeVersion,
  LOCKED_CHROME_VERSION,
  normalizeChromeVersion,
  verifyChromeVersion,
} from "./chrome-version-lock/index.js";
export type { ChromeVersionVerification } from "./chrome-version-lock/index.js";
// N05-01: thin conformance wrapper making the Canvas adapters satisfy the
// `RendererAdapter` contract from `@motion/core/renderer-adapter`.
export {
  CANVAS_FRAME_FORMAT,
  CANVAS_RENDERER_ID,
  adapterOutputMeta,
  createCanvasRendererAdapter,
  toFramesAdapterOutput,
  toStillAdapterOutput,
} from "./adapter-interface-conformance/index.js";
export type {
  AdapterOutputMeta,
  CanvasRendererAdapterOptions,
} from "./adapter-interface-conformance/index.js";

// FP10-component-fold-in-canvas-p5-svg-gsap: the Canvas scene-source gate
// (ACR-VL-07). A scene must be registered before it can render.
export {
  DEFAULT_CANVAS_SCENE_ID,
  createSceneSourceRegistry,
  registerCanvasScene,
  requireRegisteredSceneSource,
} from "./scene-source-gate.js";
export type { RegisteredCanvasScene } from "./scene-source-gate.js";
