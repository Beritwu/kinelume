// FP07-capability-effect-seam — unit tests for the effect seam.
//
// Maps to node doc §10 (Tests Required) and §11 (Acceptance Criteria):
//   - a normalized invocation (target, time, seed, params) reaches the renderer
//     through the module registry;
//   - the published support matrix is capability × binding;
//   - an unsupported pair fails closed and NAMES the pair, before any frame;
//   - the normalized `params` hash feeds the AI-11 derived cache key, so a
//     change in derivedInputs changes the key.
import { computeDerivedCacheKey } from "@motion/project-store";
import { describe, expect, it } from "vitest";

import type { EffectModule, RenderEffect } from "./contract.js";
import { UnsupportedCapabilityBindingError } from "./contract.js";
import { createEffectModuleRegistry } from "./registry.js";
import { normalizeInvocation, resolveCapabilityEffects } from "./resolve.js";

/** A minimal support-matrix effect module for the tests. */
function moduleFor(
  bindingId: string,
  capabilityIds: readonly string[],
): EffectModule {
  return {
    id: `${bindingId}-module`,
    bindingId,
    capabilityIds,
    materialize(effects: readonly RenderEffect[]) {
      return {
        inputProps: {
          [`${bindingId}Effects`]: effects.map((effect) => ({
            capabilityId: effect.capabilityId,
            target: effect.target,
            atFrame: effect.time.atFrame,
            seed: effect.seed,
            params: effect.params,
          })),
        },
      };
    },
  };
}

describe("FP07 effect seam: renderer module registry + support matrix", () => {
  it("derives the capability × binding support matrix from the registered modules", () => {
    const registry = createEffectModuleRegistry([
      moduleFor("remotion", ["camera.move", "transition"]),
      moduleFor("canvas", ["camera.move"]),
    ]);

    expect(registry.supportMatrix.isSupported("camera.move", "remotion")).toBe(true);
    expect(registry.supportMatrix.isSupported("transition", "remotion")).toBe(true);
    expect(registry.supportMatrix.isSupported("camera.move", "canvas")).toBe(true);
    expect(registry.supportMatrix.isSupported("transition", "canvas")).toBe(false);
    expect(registry.supportMatrix.capabilitiesFor("remotion")).toEqual([
      "camera.move",
      "transition",
    ]);
    expect(registry.supportMatrix.bindingsFor("camera.move")).toEqual(["remotion", "canvas"]);
    expect(registry.supportMatrix.pairs()).toEqual([
      { capabilityId: "camera.move", bindingId: "remotion" },
      { capabilityId: "transition", bindingId: "remotion" },
      { capabilityId: "camera.move", bindingId: "canvas" },
    ]);
  });

  it("refuses a duplicate (binding, capability) pair at construction", () => {
    expect(() =>
      createEffectModuleRegistry([
        moduleFor("remotion", ["camera.move"]),
        moduleFor("remotion", ["camera.move"]),
      ]),
    ).toThrow(TypeError);
  });
});

describe("FP07 effect seam: normalized invocation", () => {
  it("normalizes target/time/seed/params with explicit defaults", () => {
    const normalized = normalizeInvocation({
      capabilityId: "camera.move",
      version: "1.0.0",
      params: { direction: "push", durationInFrames: 30 },
      time: { atFrame: 12, durationInFrames: 30, easing: { type: "ease-in", params: [1, 2] } },
      seed: 9,
      target: "layer-1",
    });
    expect(normalized).toEqual({
      capabilityId: "camera.move",
      version: "1.0.0",
      target: "layer-1",
      time: { atFrame: 12, durationInFrames: 30, easing: { type: "ease-in", params: [1, 2] } },
      seed: 9,
      params: { direction: "push", durationInFrames: 30 },
    });
  });

  it("defaults target to '' and time to a fully-populated zero binding", () => {
    const normalized = normalizeInvocation({
      capabilityId: "transition",
      version: "1.0.0",
      params: { style: "fade", durationInFrames: 12 },
    });
    expect(normalized.target).toBe("");
    expect(normalized.seed).toBeNull();
    expect(normalized.time).toEqual({ atFrame: 0, durationInFrames: null, easing: null });
  });
});

describe("FP07 effect seam: fail-closed unsupported pair", () => {
  it("throws naming the capability and the binding when the pair is not wired", () => {
    const registry = createEffectModuleRegistry([moduleFor("remotion", ["camera.move"])]);
    let thrown: unknown;
    try {
      resolveCapabilityEffects({
        invocations: [
          {
            capabilityId: "transition",
            version: "1.0.0",
            params: { style: "fade", durationInFrames: 12 },
          },
        ],
        bindingId: "remotion",
        registry,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(UnsupportedCapabilityBindingError);
    const refusal = thrown as UnsupportedCapabilityBindingError;
    expect(refusal.capabilityId).toBe("transition");
    expect(refusal.bindingId).toBe("remotion");
    expect(refusal.code).toBe("CAPABILITY_EFFECT_UNSUPPORTED_BINDING");
    expect(refusal.message).toContain("transition");
    expect(refusal.message).toContain("remotion");
  });

  it("returns empty effects for a shot that declares no invocation", () => {
    const registry = createEffectModuleRegistry([moduleFor("remotion", ["camera.move"])]);
    const resolved = resolveCapabilityEffects({
      invocations: undefined,
      bindingId: "remotion",
      registry,
    });
    expect(resolved.effects).toEqual([]);
    expect(resolved.inputProps).toEqual({});
    expect(resolved.capabilityParamsHashes).toEqual([]);
  });
});

describe("FP07 effect seam: materialization + cache-key inputs", () => {
  const registry = createEffectModuleRegistry([moduleFor("remotion", ["camera.move"])]);

  it("materializes effects through the module and hashes their canonical params", () => {
    const resolved = resolveCapabilityEffects({
      invocations: [
        { capabilityId: "camera.move", version: "1.0.0", params: { direction: "push", durationInFrames: 8 } },
      ],
      bindingId: "remotion",
      registry,
    });
    expect(resolved.effects).toHaveLength(1);
    expect(resolved.capabilityParamsHashes).toHaveLength(1);
    expect(resolved.capabilityParamsHashes[0]).toMatch(/^sha256:[0-9a-f]{64}$/);
    const props = resolved.inputProps["remotionEffects"] as readonly unknown[];
    expect(props).toHaveLength(1);
  });

  it("feeds capabilityParamsHashes into the AI-11 derived cache key so a change re-keys the render", () => {
    const push = resolveCapabilityEffects({
      invocations: [{ capabilityId: "camera.move", version: "1.0.0", params: { direction: "push", durationInFrames: 8 } }],
      bindingId: "remotion",
      registry,
    });
    const pull = resolveCapabilityEffects({
      invocations: [{ capabilityId: "camera.move", version: "1.0.0", params: { direction: "pull", durationInFrames: 8 } }],
      bindingId: "remotion",
      registry,
    });
    expect(push.capabilityParamsHashes).not.toEqual(pull.capabilityParamsHashes);

    const keyFor = (capabilityParamsHashes: readonly string[]): string =>
      computeDerivedCacheKey({
        renderedInputs: {
          assetHashes: [],
          rendererDocumentHash: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
          projectRevisionHash: "revision-1",
          capabilityParamsHashes,
        },
        rendererId: "remotion",
        rendererVersion: "4.0.533",
        toolchainVersion: "node-22",
        params: { mode: "export" },
        seed: 7,
      });

    const pushKey = keyFor(push.capabilityParamsHashes);
    const pullKey = keyFor(pull.capabilityParamsHashes);
    expect(pushKey).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(pushKey).not.toBe(pullKey);
  });
});
