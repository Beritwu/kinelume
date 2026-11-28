// N05-01 Renderer Adapter Interface — Canvas conformance wrapper public entry.
//
// `@motion/renderer-canvas/adapter-interface-conformance` exposes the thin
// wrapper that makes the frozen N04-05/N04-06 Canvas adapters satisfy the
// `RendererAdapter` contract defined by `@motion/core/renderer-adapter`.

export {
  CANVAS_FRAME_FORMAT,
  CANVAS_RENDERER_ID,
  adapterOutputMeta,
  createCanvasRendererAdapter,
  toFramesAdapterOutput,
  toStillAdapterOutput,
} from "./canvas-adapter.js";
export type { AdapterOutputMeta, CanvasRendererAdapterOptions } from "./canvas-adapter.js";
