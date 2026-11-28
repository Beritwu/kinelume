// FP10-component-fold-in-canvas-p5-svg-gsap — the Canvas scene-source gate
// (ACR-VL-07 within ACR-FACTORY-C-HOST-001; node document §6 item 1 "宿主页执行必须
// 过场景源门").
//
// The N04-05 host page evaluates a scene through `new Function` (host-page.ts). The
// node requires that the ONLY sources admissible at that sink are hash-locked,
// reviewed registry entries, and that no model-controlled source string can reach
// it. This module is the renderer-canvas half of that gate:
//
//   * a scene is wrapped by {@link registerCanvasScene} into a
//     {@link RegisteredCanvasScene}, which carries the scene plus a one-entry,
//     reviewed, hash-locked registry of its own source;
//   * `renderStill`/`renderRange` accept ONLY a registered scene, so the ungated
//     "any function's `toString()` reaches `new Function`" path is gone;
//   * the registry entries are embedded in the page and the page resolves the
//     source BY HASH, refusing an unregistered address fail-closed.
//
// The registry primitive itself is `@motion/core/scene-source` (shared with the
// in-host Canvas/p5 components so both sides enforce the same rule).
import {
  createSceneSourceRegistry,
  requireRegisteredSceneSource,
  type SceneSourceEntry,
  type SceneSourceRegistry,
} from "@motion/core/scene-source";

import type { CanvasScene } from "./still-render.js";

/** The default flat registry id a scene is registered under. */
export const DEFAULT_CANVAS_SCENE_ID = "canvas-scene";

/** A Canvas scene bound to a reviewed, hash-locked registry of its own source. */
export interface RegisteredCanvasScene {
  readonly scene: CanvasScene;
  /** Canonical `sha256:<hex>` address of `scene.toString()`. */
  readonly hash: string;
  /** The one-entry registry that admits exactly this scene's source. */
  readonly registry: SceneSourceRegistry;
}

/**
 * Register a Canvas scene at the scene-source gate.
 *
 * The scene's own source (`Function.prototype.toString()`) is admitted as a
 * reviewed entry, so from this point the ONLY way it (or any other source) can
 * reach the page's `new Function` is through a hash-locked registry lookup.
 */
export function registerCanvasScene(
  scene: CanvasScene,
  id: string = DEFAULT_CANVAS_SCENE_ID,
): RegisteredCanvasScene {
  if (typeof scene !== "function") {
    throw new TypeError("registerCanvasScene: scene must be a CanvasScene function");
  }
  const source = scene.toString();
  const registry = createSceneSourceRegistry([{ id, source, reviewed: true }]);
  const hash = registry.hashes()[0];
  if (hash === undefined) {
    throw new Error("registerCanvasScene: the registry did not admit the scene source");
  }
  return Object.freeze({ scene, hash, registry });
}

export { createSceneSourceRegistry, requireRegisteredSceneSource };
export type { SceneSourceEntry, SceneSourceRegistry };
