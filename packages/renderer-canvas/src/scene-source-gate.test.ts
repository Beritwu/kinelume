// FP10-component-fold-in-canvas-p5-svg-gsap — Canvas scene-source gate tests
// (ACR-VL-07; node document §6 item 1, §10). No browser: the gate refuses before
// any launch, so these run fast.
import { contentAddressOf, createSceneSourceRegistry, SceneSourceGateError } from "@motion/core/scene-source";
import { describe, expect, it } from "vitest";

import { buildStillHostHtml } from "./host/host-page.js";
import { registerCanvasScene } from "./scene-source-gate.js";
import { renderStill } from "./still-render.js";
import type { CanvasScene } from "./still-render.js";
import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";

const CONFIG: FrameClockConfig = { fps: 30, durationInFrames: 10, width: 16, height: 16 };

const REGISTERED_SCENE: CanvasScene = (ctx, t) => {
  ctx.fillRect(t, 0, 1, 1);
};

describe("FP10 Canvas scene-source gate (ACR-VL-07)", () => {
  it("registers a scene at the content address of its own source", () => {
    const registered = registerCanvasScene(REGISTERED_SCENE);
    expect(registered.hash).toBe(contentAddressOf(REGISTERED_SCENE.toString()));
    expect(registered.registry.lookup(registered.hash)?.source).toBe(REGISTERED_SCENE.toString());
  });

  it("rejects a non-function scene", () => {
    expect(() => registerCanvasScene("not a function" as unknown as CanvasScene)).toThrow(TypeError);
  });

  it("refuses a forged registration whose source was tampered with", async () => {
    // A registry that admits a DIFFERENT source, then a scene that claims that
    // address: the tamper check must refuse it.
    const otherSource = "function scene() { return 'other'; }";
    const registry = createSceneSourceRegistry([
      { id: "other", source: otherSource, reviewed: true },
    ]);
    const forged = {
      scene: REGISTERED_SCENE,
      hash: contentAddressOf(otherSource),
      registry,
    };
    await expect(renderStill(forged, 0, CONFIG, { seed: 1 })).rejects.toBeInstanceOf(
      SceneSourceGateError,
    );
    await expect(renderStill(forged, 0, CONFIG, { seed: 1 })).rejects.toThrow(
      /SCENE_SOURCE_HASH_MISMATCH/,
    );
  });

  it("refuses a scene that is not a RegisteredCanvasScene (the ungated path is gone)", async () => {
    await expect(
      renderStill(REGISTERED_SCENE as never, 0, CONFIG, { seed: 1 }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it("embeds the reviewed sources and a fail-closed resolver in the host page", () => {
    const registered = registerCanvasScene(REGISTERED_SCENE);
    const html = buildStillHostHtml(CONFIG, registered.registry.entries());
    expect(html).toContain("window.__motionSceneSources");
    expect(html).toContain(registered.hash);
    expect(html).toContain("SCENE_SOURCE_NOT_REGISTERED");
  });
});
