// M1-02 — the native renderer's effect module.
//
// The renderer-side half of the Core effect seam: it declares the capability
// families the native production host mounts and materializes their normalized
// render effects as pure data under one reserved, host-owned key. The module is
// renderer-neutral — Core forwards the key opaquely to the adapter, which places
// it in the document input props.
//
// The binding id is configurable because the composition root currently selects
// through Core's frozen composition-host id; the engine behind the adapter is
// still the native Chrome CDP renderer.
import type {
  EffectMaterialization,
  EffectModule,
  RenderEffect,
} from "@motion/core/capability-effect";
import { CONTENT_COMPONENT_IDS, VCG_COMPONENT_IDS } from "@motion/core/frame-component";

import { CAPTION_BURN_IN_COMPONENT_ID } from "./components/caption-burn-in/index.js";
import { NATIVE_RENDERER_ID } from "../contracts.js";

/** The reserved `inputProps` key carrying the normalized render effects. */
export const NATIVE_CAPABILITY_EFFECTS_PROP = "motionCapabilityEffects";

/** The motion families the native effect module wires. */
export const NATIVE_WIRED_CAPABILITY_IDS: readonly string[] = ["camera.move", "transition"];

/** Every capability the native host mounts. */
export const NATIVE_MODULE_CAPABILITY_IDS: readonly string[] = [
  ...NATIVE_WIRED_CAPABILITY_IDS,
  ...CONTENT_COMPONENT_IDS,
  ...VCG_COMPONENT_IDS,
  CAPTION_BURN_IN_COMPONENT_ID,
];

/** Options for {@link createNativeCapabilityEffectModule}. */
export interface NativeCapabilityEffectModuleOptions {
  /** The render binding id; defaults to the native renderer id. */
  readonly bindingId?: string;
}

/**
 * Create the native `EffectModule`.
 *
 * `materialize` is pure: it returns the normalized effects as plain JSON data
 * under the reserved prop, never evaluating them.
 */
export function createNativeCapabilityEffectModule(
  options: NativeCapabilityEffectModuleOptions = {},
): EffectModule {
  const bindingId = options.bindingId ?? NATIVE_RENDERER_ID;
  return Object.freeze({
    id: "native-capability-effect",
    bindingId,
    capabilityIds: NATIVE_MODULE_CAPABILITY_IDS,
    materialize(effects: readonly RenderEffect[]): EffectMaterialization {
      return {
        inputProps: Object.freeze({
          [NATIVE_CAPABILITY_EFFECTS_PROP]: effects.map((effect) => ({ ...effect })),
        }),
      };
    },
  });
}
