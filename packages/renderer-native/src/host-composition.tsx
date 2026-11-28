// M1-02 — the native production Host Composition.
//
// This is the native port of the shipped production host. It reads every
// effect and Scene field as typed DATA (nothing is evaluated) and renders:
//
//   - `motionCapabilityEffects` — content.* / vcg.* layers, the FP49 burn-in
//     captions, camera stage transform, transition presentation, brand layer,
//     and the locked font loader;
//   - `motionScene` — the resolved MotionScene v1 document (`@motion/core`);
//   - `motionCasAssets` / `motionBrandAssets` — hash-locked CAS image/brand data.
//
// It imports ONLY `react`, `@motion/core/*` and this package's own native frame
// clock + host primitives. There is no third-party video-framework import.
import { createContext, createElement, useContext, type ReactNode } from "react";

import {
  createSeededRng,
  runFrameComponent,
  type FrameComponent,
} from "@motion/core/frame-component";
import {
  evaluate,
  validateMotionSceneValue,
  type MotionScene,
  type RenderedEffect,
  type RenderedNode,
} from "@motion/core/motion-scene";

import { useCurrentFrame, useVideoConfig } from "./frame-clock-context.js";
import { brandDecoration, type BrandAssetEntry } from "./host/brand-layer.js";
import {
  CONTENT_COMPONENTS,
  withContentImageRegistry,
} from "./host/components/content-components/index.js";
import {
  FP37_IMAGE_ASSET_INPUTS,
  FP37_IMAGE_REGISTRY,
} from "./host/components/content-components/assets.js";
import {
  createImageAssetRegistry,
  type ImageAssetEntryInput,
  type ImageAssetRegistry,
} from "./host/components/content-components/image-asset-gate.js";
import { createCaptionBurnInComponent } from "./host/components/caption-burn-in/index.js";
import { VCG_COMPONENTS, withHostImageRegistry } from "./host/components/vcg-components/index.js";
import {
  cameraStageTransform,
  firstEffectOf,
  transitionPresentation,
  type NormalizedEffect,
} from "./host/effect-transform.js";
import { LockedFontLoader } from "./host/locked-fonts.js";
import { AbsoluteFill, Freeze, Img, NativeVideo } from "./host/primitives.js";

/** Input props the document-driven adapter passes (generic, deterministic). */
export type DefaultCompositionProps = {
  readonly seed?: number;
  readonly fps?: number;
  readonly width?: number;
  readonly height?: number;
  readonly durationInFrames?: number;
  /** The normalized capability effects, under the reserved host key. */
  readonly motionCapabilityEffects?: readonly NormalizedEffect[];
  /** Optional host-injected, hash-locked CAS image entries. */
  readonly motionCasAssets?: readonly ImageAssetEntryInput[];
  readonly motionBrandAssets?: readonly BrandAssetEntry[];
  /** The resolved MotionScene v1 document. */
  readonly motionScene?: {
    readonly id?: string;
    readonly scene: unknown;
    readonly assets?: Readonly<Record<string, string>>;
  };
};

/** Base subject edge length in pixels (before any camera scale). */
const SUBJECT_BASE_PX = 64;
/** The fixed solid backdrop behind a content/scene layer stack (no hue cycling). */
const CONTENT_BACKGROUND = "#202020";

/**
 * A stable, pure 32-bit hash of a string (FNV-1a). Deterministic and
 * frame-independent, so it is safe inside a frame-pure component.
 */
function stringCode(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Fold the normalized effects into one deterministic integer. */
function effectCode(effects: readonly NormalizedEffect[] | undefined): number {
  if (effects === undefined || effects.length === 0) {
    return 0;
  }
  let code = 0;
  for (const effect of effects) {
    code = (code + stringCode(effect.capabilityId ?? "")) >>> 0;
    code = (code + stringCode(JSON.stringify(effect.params ?? {}))) >>> 0;
    code = (code + (effect.time?.atFrame ?? 0)) >>> 0;
    if (typeof effect.seed === "number") {
      code = (code + effect.seed) >>> 0;
    }
  }
  return code >>> 0;
}

/** The registered component for a `content.*` or `vcg.*` capability id, or undefined. */
function visualLayerComponentFor(capabilityId: string): FrameComponent | undefined {
  return (
    (CONTENT_COMPONENTS as Readonly<Record<string, FrameComponent>>)[capabilityId] ??
    (VCG_COMPONENTS as Readonly<Record<string, FrameComponent>>)[capabilityId]
  );
}

const ALLOWED_BLEND_MODES = new Set(["normal", "screen", "multiply", "overlay", "plus-lighter"]);

function resolveMergedCasRegistry(
  extraAssets: readonly ImageAssetEntryInput[] | undefined,
): ImageAssetRegistry {
  if (extraAssets === undefined || extraAssets.length === 0) {
    return FP37_IMAGE_REGISTRY;
  }
  return createImageAssetRegistry([...FP37_IMAGE_ASSET_INPUTS, ...extraAssets]);
}

/* -------------------------------------------------------- motion scene host */

function matrixTransform(renderedNode: RenderedNode): string {
  const [a, b, c, d, e, f] = renderedNode.matrix;
  return `matrix(${a},${b},${c},${d},${e},${f})`;
}

function maskIdFor(layerId: string): string {
  return `scene-mask-${layerId.replace(/[^A-Za-z0-9_-]/g, "_")}-${stringCode(layerId).toString(16)}`;
}

function filterIdFor(layerId: string): string {
  return `scene-filter-${layerId.replace(/[^A-Za-z0-9_-]/g, "_")}-${stringCode(layerId).toString(16)}`;
}

const MediaAssetContext = createContext<Readonly<Record<string, string>>>({});

function ClipPicture({ source }: { source: RenderedNode["source"] }): ReactNode {
  const uri = useContext(MediaAssetContext)[String(source.sourceRef)];
  if (!uri) throw new Error("Missing admitted timeline source");
  if (source.mediaKind === "audio") return null;
  const width = Number(source.w);
  const height = Number(source.h);
  const style = { width, height, objectFit: "fill" as const };
  const picture =
    source.mediaKind === "image"
      ? createElement(Img, { src: uri, style })
      : createElement(Freeze, {
          frame: Math.floor(Number(source.sourceFrame)),
          children: createElement(NativeVideo, { src: uri, style }),
        });
  return createElement("foreignObject", { x: 0, y: 0, width, height }, picture);
}

function sceneSourceElement(renderedNode: RenderedNode, overrideFill: boolean): ReactNode {
  const source = renderedNode.source as Record<string, unknown>;
  if (renderedNode.kind === "media") return createElement(ClipPicture, { source });
  const fill = overrideFill ? "#ffffff" : (source.fill as string | undefined);
  const stroke = overrideFill ? undefined : (source.stroke as string | undefined);
  if (renderedNode.kind === "text") {
    const align = source.align === "center" ? "middle" : "start";
    return createElement(
      "text",
      {
        x: 0,
        y: typeof source.fontSize === "number" ? source.fontSize : 16,
        fill: overrideFill ? "#ffffff" : (source.fill as string),
        fontFamily: source.fontFamily as string | undefined,
        fontSize: source.fontSize as number,
        fontWeight: source.fontWeight as number | undefined,
        textAnchor: align,
      },
      String(source.text ?? ""),
    );
  }
  if (source.shape === "ellipse") {
    const w = source.w as number;
    const h = source.h as number;
    return createElement("ellipse", {
      cx: w / 2,
      cy: h / 2,
      rx: w / 2,
      ry: h / 2,
      fill,
      stroke,
      strokeWidth: stroke === undefined ? undefined : (source.strokeWidth as number | undefined),
    });
  }
  return createElement("rect", {
    x: 0,
    y: 0,
    width: source.w as number,
    height: source.h as number,
    rx: source.radius as number | undefined,
    fill,
    stroke,
    strokeWidth: stroke === undefined ? undefined : (source.strokeWidth as number | undefined),
  });
}

/** One ordered filter chain for a node's effects (blur, drop-shadow, glow). */
function sceneFilterElement(renderedNode: RenderedNode): ReactNode {
  const primitives: ReactNode[] = [];
  let previous = "SourceGraphic";
  renderedNode.effects.forEach((effect: RenderedEffect, index: number) => {
    const result = `fx${index}`;
    if (effect.kind === "blur") {
      primitives.push(
        createElement("feGaussianBlur", {
          key: result,
          in: previous,
          stdDeviation: Math.max(0, effect.radius ?? 0),
          result,
        }),
      );
    } else if (effect.kind === "drop-shadow") {
      primitives.push(
        createElement("feDropShadow", {
          key: result,
          in: previous,
          dx: effect.dx ?? 0,
          dy: effect.dy ?? 0,
          stdDeviation: Math.max(0, (effect.blur ?? 0) / 2),
          floodColor: effect.color ?? "#000000",
          floodOpacity: effect.opacity ?? 1,
          result,
        }),
      );
    } else {
      const blurred = `${result}-blur`;
      const alphaOut = `${result}-a`;
      primitives.push(
        createElement("feGaussianBlur", {
          key: blurred,
          in: previous,
          stdDeviation: Math.max(0, effect.radius ?? 0),
          result: blurred,
        }),
      );
      primitives.push(
        createElement(
          "feComponentTransfer",
          { key: `${result}-alpha`, in: blurred, result: alphaOut },
          createElement("feFuncA", { type: "linear", slope: effect.intensity ?? 1 }),
        ),
      );
      let glowLayer = alphaOut;
      if (typeof effect.color === "string" && effect.color.length > 0) {
        const floodOut = `${result}-flood`;
        const tintedOut = `${result}-tinted`;
        primitives.push(
          createElement("feFlood", { key: floodOut, floodColor: effect.color, result: floodOut }),
        );
        primitives.push(
          createElement("feComposite", {
            key: tintedOut,
            in: floodOut,
            in2: alphaOut,
            operator: "in",
            result: tintedOut,
          }),
        );
        glowLayer = tintedOut;
      }
      primitives.push(
        createElement(
          "feMerge",
          { key: result, result },
          createElement("feMergeNode", { key: "a", in: glowLayer }),
          createElement("feMergeNode", { key: "b", in: previous }),
        ),
      );
    }
    previous = result;
  });
  return createElement("filter", { id: filterIdFor(renderedNode.layerId) }, ...primitives);
}

function sceneNodeElement(renderedNode: RenderedNode, key: string): ReactNode {
  const props: Record<string, unknown> = {
    key,
    transform: matrixTransform(renderedNode),
    opacity: renderedNode.opacity,
  };
  if (renderedNode.effects.length > 0) {
    props.filter = `url(#${filterIdFor(renderedNode.layerId)})`;
  }
  if (renderedNode.matte !== undefined) {
    props.mask = `url(#${maskIdFor(renderedNode.layerId)})`;
  }
  return createElement("g", props, sceneSourceElement(renderedNode, false));
}

function sceneMaskElement(renderedNode: RenderedNode): ReactNode {
  const matte = renderedNode.matte;
  if (matte === undefined) {
    return null;
  }
  const children: ReactNode[] = [];
  if (matte.mode === "alphaInverted") {
    children.push(
      createElement("rect", {
        key: "base",
        x: 0,
        y: 0,
        width: 100000,
        height: 100000,
        fill: "#000000",
      }),
    );
  }
  children.push(
    createElement(
      "g",
      { key: "source", transform: matrixTransform(matte.node), opacity: matte.node.opacity },
      sceneSourceElement(matte.node, true),
    ),
  );
  return createElement("mask", { id: maskIdFor(renderedNode.layerId) }, ...children);
}

/** Render one evaluated RenderTree as a single deterministic SVG. */
function sceneTreeElement(tree: ReturnType<typeof evaluate>): ReactNode {
  const defs: ReactNode[] = [];
  const groups: ReactNode[] = [];
  tree.layers.forEach((renderedNode, index) => {
    if (renderedNode.effects.length > 0) {
      defs.push(
        createElement("g", { key: `f-${renderedNode.layerId}` }, sceneFilterElement(renderedNode)),
      );
    }
    if (renderedNode.matte !== undefined) {
      defs.push(
        createElement("g", { key: `m-${renderedNode.layerId}` }, sceneMaskElement(renderedNode)),
      );
    }
    groups.push(sceneNodeElement(renderedNode, `layer-${index}`));
  });
  return createElement(
    "svg",
    {
      width: tree.width,
      height: tree.height,
      viewBox: `0 0 ${tree.width} ${tree.height}`,
      xmlns: "http://www.w3.org/2000/svg",
    },
    createElement("defs", null, ...defs),
    ...groups,
  );
}

function MotionSceneLayer({
  spec,
  frame,
  seed,
}: {
  readonly spec: NonNullable<DefaultCompositionProps["motionScene"]>;
  readonly frame: number;
  readonly seed: number;
}): ReactNode {
  // Defence in depth: re-validate the Scene with the pure validator before evaluation.
  const validated = validateMotionSceneValue(spec.scene);
  const tree = evaluate(validated.scene, spec.id ?? "main", frame, { seed });
  return createElement(
    MediaAssetContext.Provider,
    { value: spec.assets ?? {} },
    sceneTreeElement(tree),
  );
}

/**
 * Mount the `content.*`, `vcg.*`, and `motion.scene` layers for this frame.
 *
 * `vcg.*` / `content.*` layers with `zIndex < 0` composite behind
 * `MotionSceneLayer` (`zIndex: 0`), while layers with `zIndex > 0` composite
 * above it, all inside the unified camera transform container.
 */
function contentLayers(
  effects: readonly NormalizedEffect[] | undefined,
  motionScene: DefaultCompositionProps["motionScene"],
  frame: number,
  fps: number,
  baseSeed: number,
  casRegistry: ImageAssetRegistry,
  brandAssets: readonly BrandAssetEntry[],
): { readonly hasContent: boolean; readonly layers: readonly unknown[] } {
  const indexed: { readonly zIndex: number; readonly order: number; readonly node: unknown }[] = [];
  let hasContent = false;
  for (const [index, effect] of (effects ?? []).entries()) {
    const component = visualLayerComponentFor(effect.capabilityId ?? "");
    if (component === undefined) {
      continue;
    }
    hasContent = true;
    const atFrame = effect.time?.atFrame ?? 0;
    const duration = effect.time?.durationInFrames;
    const visible =
      frame >= atFrame && (typeof duration !== "number" || frame < atFrame + duration);
    if (!visible) {
      continue;
    }
    const relFrame = frame - atFrame;
    const layerSeed =
      typeof effect.effectiveSeed === "number"
        ? effect.effectiveSeed
        : typeof effect.seed === "number"
          ? effect.seed
          : baseSeed;
    const componentProps: Record<string, unknown> = { ...(effect.params ?? {}) };
    if (
      effect.capabilityId === "vcg.vector.scene" &&
      typeof effect.instanceId === "string" &&
      effect.instanceId.length > 0 &&
      componentProps["instanceKey"] === undefined
    ) {
      componentProps["instanceKey"] = effect.instanceId;
    }
    const output = withContentImageRegistry(casRegistry, () =>
      withHostImageRegistry(casRegistry, () =>
        runFrameComponent(component, {
          time: relFrame / fps,
          frame: relFrame,
          fps,
          seed: layerSeed,
          rng: createSeededRng(layerSeed),
          props: componentProps as never,
        }),
      ),
    );
    const params = effect.params ?? {};
    const width = params["width"];
    const height = params["height"];
    const x = typeof params["x"] === "number" && Number.isFinite(params["x"]) ? params["x"] : 0;
    const y = typeof params["y"] === "number" && Number.isFinite(params["y"]) ? params["y"] : 0;
    const zIndex =
      typeof params["zIndex"] === "number" && Number.isInteger(params["zIndex"])
        ? params["zIndex"]
        : 0;
    const opacity =
      typeof params["opacity"] === "number" && Number.isFinite(params["opacity"])
        ? Math.max(0, Math.min(1, params["opacity"]))
        : undefined;
    const blendRaw = params["blendMode"];
    const mixBlendMode =
      typeof blendRaw === "string" && ALLOWED_BLEND_MODES.has(blendRaw) && blendRaw !== "normal"
        ? blendRaw
        : undefined;

    indexed.push({
      zIndex,
      order: index,
      node: createElement(
        "div",
        {
          key:
            typeof effect.instanceId === "string" && effect.instanceId.length > 0
              ? `content-layer-${effect.instanceId}`
              : `content-layer-${index}`,
          style: {
            position: "absolute",
            left: x,
            top: y,
            width: typeof width === "number" ? width : undefined,
            height: typeof height === "number" ? height : undefined,
            ...(opacity !== undefined ? { opacity } : {}),
            ...(mixBlendMode !== undefined ? { mixBlendMode: mixBlendMode as never } : {}),
            overflow: "hidden",
          },
        },
        output as never,
        ...(effect.capabilityId === "vcg.type.kinetic" ? brandDecoration(params, brandAssets) : []),
      ),
    });
  }

  if (motionScene !== undefined) {
    hasContent = true;
    indexed.push({
      zIndex: 0,
      order: Number.MAX_SAFE_INTEGER,
      node: createElement(
        "div",
        {
          key: "motion-scene-layer",
          style: { position: "absolute", inset: 0, pointerEvents: "none" },
        },
        createElement(MotionSceneLayer, { spec: motionScene, frame, seed: baseSeed }),
      ),
    });
  }

  indexed.sort((a, b) => (a.zIndex !== b.zIndex ? a.zIndex - b.zIndex : a.order - b.order));
  return { hasContent, layers: indexed.map((entry) => entry.node) };
}

/** The burn-in caption layer. */
const CAPTION_BURN_IN_COMPONENT = createCaptionBurnInComponent();

function burnInLayer(
  effects: readonly NormalizedEffect[] | undefined,
  frame: number,
  fps: number,
  baseSeed: number,
): unknown {
  const effect = firstEffectOf(effects, CAPTION_BURN_IN_COMPONENT.id);
  if (effect === undefined) {
    return null;
  }
  const output = runFrameComponent(CAPTION_BURN_IN_COMPONENT, {
    time: frame / fps,
    frame,
    fps,
    seed: baseSeed,
    rng: createSeededRng(baseSeed),
    props: (effect.params ?? {}) as never,
  });
  return createElement(
    "div",
    { key: "caption-burn-in", style: { position: "absolute", inset: 0, pointerEvents: "none" } },
    output as never,
  );
}

/** The native production scene component (the document default export). */
export function MotionSceneHost({
  seed,
  durationInFrames,
  motionCapabilityEffects,
  motionCasAssets,
  motionBrandAssets,
  motionScene,
}: DefaultCompositionProps): ReactNode {
  const frame = useCurrentFrame();
  const config = useVideoConfig();
  const fps = config.fps;
  const base = typeof seed === "number" ? seed : 0;
  const effects = effectCode(motionCapabilityEffects);
  const totalFrames =
    typeof durationInFrames === "number" ? durationInFrames : config.durationInFrames;
  const hue = ((base + effects) * 37 + frame * 7) % 360;
  const camera = cameraStageTransform(motionCapabilityEffects, frame, totalFrames);
  const transition = transitionPresentation(motionCapabilityEffects, frame, totalFrames);
  const casRegistry = resolveMergedCasRegistry(motionCasAssets);
  const { hasContent, layers } = contentLayers(
    motionCapabilityEffects,
    motionScene,
    frame,
    fps,
    base,
    casRegistry,
    motionBrandAssets ?? [],
  );
  const burnIn = burnInLayer(motionCapabilityEffects, frame, fps, base);

  // Shallow Depth-of-Field optical veil (sharp focus band, soft near/far bokeh)
  const dofVeil =
    camera.dofBlurPx > 0
      ? createElement("div", {
          key: "stage-dof-veil",
          style: {
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            backdropFilter: `blur(${camera.dofBlurPx.toFixed(1)}px)`,
            WebkitBackdropFilter: `blur(${camera.dofBlurPx.toFixed(1)}px)`,
            maskImage: `linear-gradient(to bottom, rgba(0,0,0,0.95) 0%, rgba(0,0,0,0) ${Math.max(10, Math.round((camera.focusBandCenter - 0.14) * 100))}%, rgba(0,0,0,0) ${Math.min(90, Math.round((camera.focusBandCenter + 0.14) * 100))}%, rgba(0,0,0,0.95) 100%)`,
            WebkitMaskImage: `linear-gradient(to bottom, rgba(0,0,0,0.95) 0%, rgba(0,0,0,0) ${Math.max(10, Math.round((camera.focusBandCenter - 0.14) * 100))}%, rgba(0,0,0,0) ${Math.min(90, Math.round((camera.focusBandCenter + 0.14) * 100))}%, rgba(0,0,0,0.95) 100%)`,
          },
        })
      : null;

  // Cinematic follow-spot light pool
  const followSpotOverlay = camera.followSpot
    ? createElement("div", {
        key: "stage-follow-spot",
        style: {
          position: "absolute",
          inset: 0,
          pointerEvents: "none",
          background: `radial-gradient(62% 52% at 50% ${Math.round(camera.focusBandCenter * 100)}%, rgba(255,255,255,0.06) 0%, rgba(0,0,0,0) 58%, rgba(0,0,0,0.38) 100%)`,
        },
      })
    : null;

  // Luminous leading seam for geometric wipe transitions
  const wipeSeam =
    transition.style === "wipe" &&
    transition.wipeEdgePercent !== undefined &&
    transition.progress > 0.01 &&
    transition.progress < 0.99
      ? createElement("div", {
          key: "transition-wipe-seam",
          style:
            transition.direction === "up" || transition.direction === "down"
              ? {
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: `${transition.wipeEdgePercent}%`,
                  height: 3,
                  background:
                    "linear-gradient(90deg, transparent, #38bdf8, #e0f2fe, #38bdf8, transparent)",
                  boxShadow: "0 0 22px rgba(56, 189, 248, 0.85)",
                  pointerEvents: "none",
                }
              : {
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  left: `${transition.wipeEdgePercent}%`,
                  width: 3,
                  background:
                    "linear-gradient(180deg, transparent, #38bdf8, #e0f2fe, #38bdf8, transparent)",
                  boxShadow: "0 0 22px rgba(56, 189, 248, 0.85)",
                  pointerEvents: "none",
                },
        })
      : null;

  const transitionWrapperStyle = {
    position: "absolute" as const,
    inset: 0,
    opacity: transition.opacity,
    ...(transition.clipPath !== undefined ? { clipPath: transition.clipPath } : {}),
    ...(transition.transform !== undefined ? { transform: transition.transform } : {}),
    ...(transition.filter !== undefined ? { filter: transition.filter } : {}),
  };

  if (hasContent) {
    return createElement(
      AbsoluteFill,
      { style: { backgroundColor: CONTENT_BACKGROUND } },
      createElement(LockedFontLoader),
      createElement(
        "div",
        { style: transitionWrapperStyle },
        createElement(
          "div",
          {
            style: {
              position: "absolute",
              inset: 0,
              transform: camera.cssTransform,
              transformStyle: "preserve-3d",
            },
          },
          ...(layers as never[]),
        ),
        dofVeil,
        followSpotOverlay,
      ),
      wipeSeam,
      burnIn as never,
    );
  }

  return createElement(
    AbsoluteFill,
    { style: { backgroundColor: "#05070d" } },
    createElement(LockedFontLoader),
    createElement(
      "div",
      {
        style: {
          ...transitionWrapperStyle,
          backgroundColor: `hsl(${hue}, 60%, 40%)`,
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
        },
      },
      createElement("div", {
        style: {
          width: `${SUBJECT_BASE_PX}px`,
          height: `${SUBJECT_BASE_PX}px`,
          backgroundColor: "#ffffff",
          transform: camera.cssTransform,
        },
      }),
    ),
    wipeSeam,
    burnIn as never,
  );
}

/** Named root export the native host harness also accepts. */
export const Root = MotionSceneHost;

export default MotionSceneHost;

/** The scene intentionally ignores `motionScene` typing here; it is validated on use. */
export type { MotionScene };
