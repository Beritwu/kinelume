// ACR-HOST-COMPOSITE-001 — Registered `vcg.*` FrameComponents for the single Remotion host.

import {
  VCG_COMPONENT_VERSION,
  assertVcgComponentParams,
  defineFrameComponent,
  type FrameComponent,
  type FrameComponentReadiness,
  type FrameRenderContext,
  type VcgAnimatedChartProps,
  type VcgArtDecoProps,
  type VcgCelAnimeProps,
  type VcgCharacterRigProps,
  type VcgComponentId,
  type VcgKineticTypeProps,
  type VcgMaterialGlassProps,
  type VcgMaterialLiquidSdfProps,
  type VcgMaterialPbrSurfaceProps,
  type VcgPaperIllustratedProps,
  type VcgParticleAnalytic2dProps,
  type VcgPostCinematicChainProps,
  type VcgSdfField2dProps,
  type VcgUkiyoEProps,
  type VcgUiShowcaseProps,
  type VcgVectorPathMorphProps,
  type VcgVectorSceneProps,
  type VcgWaterSurfaceProps,
} from "@motion/core/frame-component";

import { FP37_IMAGE_REGISTRY } from "../content-components/assets.js";
import type { ImageAssetRegistry } from "../content-components/image-asset-gate.js";
import {
  renderVcgAnimatedChart,
  renderVcgKineticType,
  renderVcgPaperIllustrated,
  renderVcgParticleAnalytic2d,
  renderVcgUiShowcase,
  renderVcgVectorPathMorph,
} from "./render-2d.js";
import {
  renderVcgMaterialGlass,
  renderVcgMaterialLiquidSdf,
  renderVcgMaterialPbrSurface,
  renderVcgPostCinematicChain,
  renderVcgSdfField2d,
  renderVcgWaterSurface,
} from "./render-gpu.js";
import { renderCharacterRig } from "../character-components/render-character.js";
import { renderVcgVectorScene } from "../vector-scene/render-vector-scene.js";
import { renderVcgArtDeco, renderVcgCelAnime, renderVcgUkiyoE } from "../style-components/index.js";

interface ReadinessProps {
  readonly assetsLoaded?: boolean;
}

function vcgReadiness(props: ReadinessProps): FrameComponentReadiness {
  if (props.assetsLoaded === false) {
    return { ready: false, pending: ["image-assets"] };
  }
  const doc = (globalThis as unknown as { document?: { fonts?: { status?: string } } }).document;
  if (doc?.fonts?.status === "loading") {
    return { ready: false, pending: ["fonts"] };
  }
  return { ready: true, pending: [] };
}

let activeImageRegistry: ImageAssetRegistry = FP37_IMAGE_REGISTRY;

/** Host-internal hook allowing `host-source.ts` to bind per-render `motionCasAssets`. */
export function withHostImageRegistry<T>(registry: ImageAssetRegistry, fn: () => T): T {
  const prev = activeImageRegistry;
  activeImageRegistry = registry;
  try {
    return fn();
  } finally {
    activeImageRegistry = prev;
  }
}

export const vcgVectorPathMorphComponent = defineFrameComponent<VcgVectorPathMorphProps>({
  id: "vcg.vector.path-morph",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgVectorPathMorph(context) { return renderVcgVectorPathMorph(context); }",
  readiness: (context: FrameRenderContext<VcgVectorPathMorphProps>) => vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgVectorPathMorphProps>) => {
    const props = assertVcgComponentParams("vcg.vector.path-morph", context.props);
    return renderVcgVectorPathMorph(props, context.frame);
  },
});

export const vcgKineticTypeComponent = defineFrameComponent<VcgKineticTypeProps>({
  id: "vcg.type.kinetic",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgKineticType(context) { return renderVcgKineticType(context); }",
  readiness: (context: FrameRenderContext<VcgKineticTypeProps>) => vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgKineticTypeProps>) => {
    const props = assertVcgComponentParams("vcg.type.kinetic", context.props);
    return renderVcgKineticType(props, context.frame);
  },
});

export const vcgAnimatedChartComponent = defineFrameComponent<VcgAnimatedChartProps>({
  id: "vcg.chart.animated",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgAnimatedChart(context) { return renderVcgAnimatedChart(context); }",
  readiness: (context: FrameRenderContext<VcgAnimatedChartProps>) => vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgAnimatedChartProps>) => {
    const props = assertVcgComponentParams("vcg.chart.animated", context.props);
    return renderVcgAnimatedChart(props, context.frame);
  },
});

export const vcgUiShowcaseComponent = defineFrameComponent<VcgUiShowcaseProps>({
  id: "vcg.ui.showcase",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgUiShowcase(context) { return renderVcgUiShowcase(context); }",
  readiness: (context: FrameRenderContext<VcgUiShowcaseProps>) => vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgUiShowcaseProps>) => {
    const props = assertVcgComponentParams("vcg.ui.showcase", context.props);
    return renderVcgUiShowcase(props, context.frame, activeImageRegistry);
  },
});

export const vcgSdfField2dComponent = defineFrameComponent<VcgSdfField2dProps>({
  id: "vcg.sdf.field2d",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgSdfField2d(context) { return renderVcgSdfField2d(context); }",
  readiness: (context: FrameRenderContext<VcgSdfField2dProps>) => vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgSdfField2dProps>) => {
    const props = assertVcgComponentParams("vcg.sdf.field2d", context.props);
    return renderVcgSdfField2d(props, context.frame, context.fps, context.seed);
  },
});

export const vcgMaterialGlassComponent = defineFrameComponent<VcgMaterialGlassProps>({
  id: "vcg.material.glass",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgMaterialGlass(context) { return renderVcgMaterialGlass(context); }",
  readiness: (context: FrameRenderContext<VcgMaterialGlassProps>) => vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgMaterialGlassProps>) => {
    const props = assertVcgComponentParams("vcg.material.glass", context.props);
    return renderVcgMaterialGlass(props, context.frame, context.fps, context.seed);
  },
});

export const vcgMaterialLiquidSdfComponent = defineFrameComponent<VcgMaterialLiquidSdfProps>({
  id: "vcg.material.liquid-sdf",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgMaterialLiquidSdf(context) { return renderVcgMaterialLiquidSdf(context); }",
  readiness: (context: FrameRenderContext<VcgMaterialLiquidSdfProps>) =>
    vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgMaterialLiquidSdfProps>) => {
    const props = assertVcgComponentParams("vcg.material.liquid-sdf", context.props);
    return renderVcgMaterialLiquidSdf(props, context.frame, context.fps, context.seed);
  },
});

export const vcgPostCinematicChainComponent = defineFrameComponent<VcgPostCinematicChainProps>({
  id: "vcg.post.cinematic-chain",
  version: VCG_COMPONENT_VERSION,
  source:
    "function vcgPostCinematicChain(context) { return renderVcgPostCinematicChain(context); }",
  readiness: (context: FrameRenderContext<VcgPostCinematicChainProps>) =>
    vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgPostCinematicChainProps>) => {
    const props = assertVcgComponentParams("vcg.post.cinematic-chain", context.props);
    return renderVcgPostCinematicChain(props, context.frame, context.fps, context.seed);
  },
});

export const vcgPaperIllustratedComponent = defineFrameComponent<VcgPaperIllustratedProps>({
  id: "vcg.paper.illustrated",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgPaperIllustrated(context) { return renderVcgPaperIllustrated(context); }",
  readiness: (context: FrameRenderContext<VcgPaperIllustratedProps>) => vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgPaperIllustratedProps>) => {
    const props = assertVcgComponentParams("vcg.paper.illustrated", context.props);
    return renderVcgPaperIllustrated(props, context.frame, context.fps, context.seed);
  },
});

export const vcgParticleAnalytic2dComponent = defineFrameComponent<VcgParticleAnalytic2dProps>({
  id: "vcg.particle.analytic2d",
  version: VCG_COMPONENT_VERSION,
  source:
    "function vcgParticleAnalytic2d(context) { return renderVcgParticleAnalytic2d(context); }",
  readiness: (context: FrameRenderContext<VcgParticleAnalytic2dProps>) =>
    vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgParticleAnalytic2dProps>) => {
    const props = assertVcgComponentParams("vcg.particle.analytic2d", context.props);
    return renderVcgParticleAnalytic2d(props, context.frame, context.fps, context.seed);
  },
});

export const vcgWaterSurfaceComponent = defineFrameComponent<VcgWaterSurfaceProps>({
  id: "vcg.water.surface",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgWaterSurface(context) { return renderVcgWaterSurface(context); }",
  readiness: (context: FrameRenderContext<VcgWaterSurfaceProps>) => vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgWaterSurfaceProps>) => {
    const props = assertVcgComponentParams("vcg.water.surface", context.props);
    return renderVcgWaterSurface(props, context.frame, context.fps, context.seed);
  },
});

export const vcgMaterialPbrSurfaceComponent = defineFrameComponent<VcgMaterialPbrSurfaceProps>({
  id: "vcg.material.pbr-surface",
  version: VCG_COMPONENT_VERSION,
  source:
    "function vcgMaterialPbrSurface(context) { return renderVcgMaterialPbrSurface(context); }",
  readiness: (context: FrameRenderContext<VcgMaterialPbrSurfaceProps>) =>
    vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgMaterialPbrSurfaceProps>) => {
    const props = assertVcgComponentParams("vcg.material.pbr-surface", context.props);
    return renderVcgMaterialPbrSurface(props, context.frame, context.fps, context.seed);
  },
});

export const vcgCharacterRigComponent = defineFrameComponent<VcgCharacterRigProps>({
  id: "vcg.character.rig",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgCharacterRig(context) { return renderCharacterRig(context); }",
  readiness: (context: FrameRenderContext<VcgCharacterRigProps>) => vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgCharacterRigProps>) => {
    const props = assertVcgComponentParams("vcg.character.rig", context.props);
    return renderCharacterRig(
      {
        width: props.width,
        height: props.height,
        rigFamily: props.rigFamily ?? "vm-humanoid-v1",
        look: props.look ?? "presenter-slate",
        action: props.action ?? "explain",
        ...(props.speed !== undefined ? { speed: props.speed } : {}),
        ...(props.accentColor !== undefined ? { accentColor: props.accentColor } : {}),
        ...(props.background !== undefined ? { background: props.background } : {}),
        ...(props.caption !== undefined ? { caption: props.caption } : {}),
        ...(props.seed !== undefined ? { seed: props.seed } : {}),
        ...(props.appearanceId !== undefined ? { appearanceId: props.appearanceId } : {}),
        ...(props.actionSequence !== undefined ? { actionSequence: props.actionSequence } : {}),
        ...(props.blendFrames !== undefined ? { blendFrames: props.blendFrames } : {}),
        ...(props.propBinding !== undefined ? { propBinding: props.propBinding } : {}),
        ...(props.energyLipsync !== undefined ? { energyLipsync: props.energyLipsync } : {}),
        ...(props.instanceKey !== undefined ? { instanceKey: props.instanceKey } : {}),
      },
      context.frame,
      context.fps,
    );
  },
});

export const vcgVectorSceneComponent = defineFrameComponent<VcgVectorSceneProps>({
  id: "vcg.vector.scene",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgVectorScene(context) { return renderVcgVectorScene(context); }",
  readiness: (context: FrameRenderContext<VcgVectorSceneProps>) => vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgVectorSceneProps>) => {
    const props = assertVcgComponentParams("vcg.vector.scene", context.props);
    return renderVcgVectorScene(props, context.frame);
  },
});

/* ------------------------------------- RA-21: native procedural art algorithms */

export const vcgArtCelAnimeComponent = defineFrameComponent<VcgCelAnimeProps>({
  id: "vcg.art.cel-anime",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgArtCelAnime(context) { return renderVcgCelAnime(context); }",
  readiness: (context: FrameRenderContext<VcgCelAnimeProps>) => vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgCelAnimeProps>) => {
    const props = assertVcgComponentParams("vcg.art.cel-anime", context.props);
    return renderVcgCelAnime(props, context.frame, context.fps, context.rng);
  },
});

export const vcgArtDecoComponent = defineFrameComponent<VcgArtDecoProps>({
  id: "vcg.art.art-deco",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgArtDeco(context) { return renderVcgArtDeco(context); }",
  readiness: (context: FrameRenderContext<VcgArtDecoProps>) => vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgArtDecoProps>) => {
    const props = assertVcgComponentParams("vcg.art.art-deco", context.props);
    return renderVcgArtDeco(props, context.frame, context.fps, context.rng);
  },
});

export const vcgArtUkiyoEComponent = defineFrameComponent<VcgUkiyoEProps>({
  id: "vcg.art.ukiyo-e",
  version: VCG_COMPONENT_VERSION,
  source: "function vcgArtUkiyoE(context) { return renderVcgUkiyoE(context); }",
  readiness: (context: FrameRenderContext<VcgUkiyoEProps>) => vcgReadiness(context.props),
  render: (context: FrameRenderContext<VcgUkiyoEProps>) => {
    const props = assertVcgComponentParams("vcg.art.ukiyo-e", context.props);
    return renderVcgUkiyoE(props, context.frame, context.fps, context.rng);
  },
});

export const VCG_COMPONENTS: Readonly<Record<VcgComponentId, FrameComponent>> = Object.freeze({
  "vcg.vector.path-morph": vcgVectorPathMorphComponent as FrameComponent,
  "vcg.type.kinetic": vcgKineticTypeComponent as FrameComponent,
  "vcg.chart.animated": vcgAnimatedChartComponent as FrameComponent,
  "vcg.ui.showcase": vcgUiShowcaseComponent as FrameComponent,
  "vcg.sdf.field2d": vcgSdfField2dComponent as FrameComponent,
  "vcg.material.glass": vcgMaterialGlassComponent as FrameComponent,
  "vcg.material.liquid-sdf": vcgMaterialLiquidSdfComponent as FrameComponent,
  "vcg.post.cinematic-chain": vcgPostCinematicChainComponent as FrameComponent,
  "vcg.paper.illustrated": vcgPaperIllustratedComponent as FrameComponent,
  "vcg.particle.analytic2d": vcgParticleAnalytic2dComponent as FrameComponent,
  "vcg.water.surface": vcgWaterSurfaceComponent as FrameComponent,
  "vcg.material.pbr-surface": vcgMaterialPbrSurfaceComponent as FrameComponent,
  "vcg.character.rig": vcgCharacterRigComponent as FrameComponent,
  "vcg.vector.scene": vcgVectorSceneComponent as FrameComponent,
  "vcg.art.cel-anime": vcgArtCelAnimeComponent as FrameComponent,
  "vcg.art.art-deco": vcgArtDecoComponent as FrameComponent,
  "vcg.art.ukiyo-e": vcgArtUkiyoEComponent as FrameComponent,
});
