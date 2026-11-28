// N05-07 Rendering & Export Test Harness — shared fixture constants.
//
// One place for the standard end-to-end fixture's Project/Shot/composition
// values, so the Canvas and Remotion paths render the exact same frame domain
// and the provenance assertions compare like-for-like. Values are fixed (not
// randomized) because the whole point of the harness is determinism.
import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import type { AdapterRenderParams, RendererRequirement } from "@motion/core";

/** Owning project id of the standard test fixture. */
export const N05_E2E_PROJECT_ID = "n05-07-e2e-project";

/** The single test Shot the harness renders and exports. */
export const N05_E2E_SHOT_ID = `${N05_E2E_PROJECT_ID}:shot-1`;

/** The content-addressed source asset feeding the fixture Shot. */
export const N05_E2E_ASSET_HASH = `sha256:${"a".repeat(64)}`;

/** Deterministic global seed of the fixture Project. */
export const N05_E2E_SEED = 7;

/** Frame-domain composition of the fixture Project (N02-01 `composition`). */
export const N05_E2E_COMPOSITION = {
  width: 64,
  height: 64,
  fps: 30,
  durationInFrames: 90,
} as const;

/** The N04-01 frame clock the harness passes to every adapter render call. */
export const N05_E2E_CONFIG: FrameClockConfig = {
  fps: N05_E2E_COMPOSITION.fps,
  durationInFrames: N05_E2E_COMPOSITION.durationInFrames,
  width: N05_E2E_COMPOSITION.width,
  height: N05_E2E_COMPOSITION.height,
};

/** Shared adapter render parameters (N04-01 config + N04-02 seed). */
export const N05_E2E_RENDER_PARAMS: AdapterRenderParams = {
  config: N05_E2E_CONFIG,
  seed: N05_E2E_SEED,
};

/** Half-open frame range every scenario renders. */
export const N05_E2E_RENDER_RANGE = { startFrame: 0, endFrame: 3 } as const;

/** Toolchain version string recorded on the receipt's environment edge. */
export const N05_E2E_TOOLCHAIN = "node-22/chrome-154.0.8037.57/ffmpeg-7";

/** Fixed timestamp for deterministic provenance/receipt tests. */
export const N05_E2E_RECORDED_AT = "2026-02-01T00:00:00.000Z";

/** The two structured asset-form scenarios the harness covers. */
export const N05_E2E_ASSET_FORMS = ["component", "procedural-2d"] as const;

/** One member of {@link N05_E2E_ASSET_FORMS}. */
export type N05E2EAssetForm = (typeof N05_E2E_ASSET_FORMS)[number];

/** Map a scenario asset form to the N05-03 structured requirement signal. */
export function requirementForAssetForm(assetForm: N05E2EAssetForm): RendererRequirement {
  return assetForm === "component" ? { assetForm, requiresReactComponent: true } : { assetForm };
}

/**
 * The renderer id a rule-table-only scenario is expected to select.
 *
 * ACR-FACTORY-C-HOST-001 (FP09): Remotion is the single composition host, so
 * every recognised asset form selects it. Canvas is no longer selectable.
 */
export function expectedPreferredRenderer(_assetForm: N05E2EAssetForm): "remotion" {
  void _assetForm;
  return "remotion";
}

/** The renderer binding `document.kind` label used per scenario. */
export function documentKindForAssetForm(_assetForm: N05E2EAssetForm): string {
  void _assetForm;
  return "native-composition";
}

/** The N02-01 `RendererBinding.rendererId` used per scenario. */
export function bindingRendererIdForAssetForm(_assetForm: N05E2EAssetForm): "remotion" {
  void _assetForm;
  return "remotion";
}
