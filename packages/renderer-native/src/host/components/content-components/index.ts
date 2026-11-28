// FP37-content-component-pack-v1 — the six registered content components.
//
// Each component is a frame-pure `FrameComponent` (FP09 contract): output depends
// only on `frame`/`time`/`seed` and the typed parameters; it uses the host virtual
// clock and seeded rng, declares readiness only when fonts and images are loaded,
// makes no network request (I-7), escapes all dynamic text (I-6), and NEVER accepts
// code, HTML, a path or a shell string (I-1, I-2 — the parameter validator refuses
// them before render). The model supplies parameters only.
//
// This module is Node-safe: it imports `react` (isomorphic element construction)
// and `@motion/core` only; the image readiness check reaches the DOM through an
// optional `globalThis.document` guard, so the same code runs in the Node tests
// and inside the bundled composition page.
import {
  CONTENT_COMPONENT_VERSION,
  assertContentComponentParams,
  defineFrameComponent,
  type ArchitectureDiagramProps,
  type ChartComponentProps,
  type CodeComponentProps,
  type ContentComponentId,
  type Css3dComponentProps,
  type FrameComponent,
  type FrameComponentReadiness,
  type FrameRenderContext,
  type ImagePlacementProps,
  type TerminalReplayProps,
} from "@motion/core/frame-component";

import { FP37_IMAGE_REGISTRY } from "./assets.js";
import type { ImageAssetRegistry } from "./image-asset-gate.js";
import {
  renderArchitecture,
  renderChart,
  renderCode,
  renderCss3d,
  renderImagePlacement,
  renderTerminal,
} from "./render.js";

/** The default composition length used to bound clock-driven motion. */
const DEFAULT_DURATION_FRAMES = 30;

interface ReadinessProps {
  readonly assetsLoaded?: boolean;
}

/**
 * The shared readiness gate: not-ready only while the caller reports assets
 * pending. M1-02 adaptation: the native host capture pass (`__VM_READINESS__`)
 * awaits `document.fonts.ready` BEFORE taking a screenshot, so a frame must not
 * throw merely because a face is still loading (which is the normal state while
 * the brand/locked font hooks run). The explicit `assetsLoaded` flag still gates.
 */
function contentReadiness(props: ReadinessProps): FrameComponentReadiness {
  if (props.assetsLoaded === false) {
    return { ready: false, pending: ["image-assets"] };
  }
  return { ready: true, pending: [] };
}

/* ------------------------------------------------------------- components */

/** `content.code`: typing, syntax highlight and diff, driven by typed parameters. */
export const contentCodeComponent = defineFrameComponent<CodeComponentProps>({
  id: "content.code",
  version: CONTENT_COMPONENT_VERSION,
  source: "function contentCode(context) { return renderCode(context); }",
  readiness: (context: FrameRenderContext<CodeComponentProps>) => contentReadiness(context.props),
  render: (context: FrameRenderContext<CodeComponentProps>) => {
    const props = assertContentComponentParams("content.code", context.props);
    return renderCode(props, context.frame);
  },
});

/** `content.terminal`: displays recorded command/exit-code/output evidence only. */
export const contentTerminalComponent = defineFrameComponent<TerminalReplayProps>({
  id: "content.terminal",
  version: CONTENT_COMPONENT_VERSION,
  source: "function contentTerminal(context) { return renderTerminal(context); }",
  readiness: (context: FrameRenderContext<TerminalReplayProps>) => contentReadiness(context.props),
  render: (context: FrameRenderContext<TerminalReplayProps>) => {
    const props = assertContentComponentParams("content.terminal", context.props);
    return renderTerminal(props, context.frame);
  },
});

/** `content.chart`: typed series + axis, chart type from a fixed list. */
export const contentChartComponent = defineFrameComponent<ChartComponentProps>({
  id: "content.chart",
  version: CONTENT_COMPONENT_VERSION,
  source: "function contentChart(context) { return renderChart(context); }",
  readiness: (context: FrameRenderContext<ChartComponentProps>) => contentReadiness(context.props),
  render: (context: FrameRenderContext<ChartComponentProps>) => {
    const props = assertContentComponentParams("content.chart", context.props);
    return renderChart(props);
  },
});

/** `content.architecture`: typed nodes/edges rendered on the existing SVG path. */
export const contentArchitectureComponent = defineFrameComponent<ArchitectureDiagramProps>({
  id: "content.architecture",
  version: CONTENT_COMPONENT_VERSION,
  source: "function contentArchitecture(context) { return renderArchitecture(context); }",
  readiness: (context: FrameRenderContext<ArchitectureDiagramProps>) =>
    contentReadiness(context.props),
  render: (context: FrameRenderContext<ArchitectureDiagramProps>) => {
    const props = assertContentComponentParams("content.architecture", context.props);
    return renderArchitecture(props);
  },
});

let activeContentImageRegistry: ImageAssetRegistry = FP37_IMAGE_REGISTRY;

/** Host-internal hook binding a merged CAS image registry for the duration of a frame. */
export function withContentImageRegistry<T>(registry: ImageAssetRegistry, fn: () => T): T {
  const prev = activeContentImageRegistry;
  activeContentImageRegistry = registry;
  try {
    return fn();
  } finally {
    activeContentImageRegistry = prev;
  }
}

/** `content.image`: places one CAS asset reference with bounded fit/crop/motion. */
export const contentImageComponent = defineFrameComponent<ImagePlacementProps>({
  id: "content.image",
  version: CONTENT_COMPONENT_VERSION,
  source: "function contentImage(context) { return renderImage(context); }",
  readiness: (context: FrameRenderContext<ImagePlacementProps>) => contentReadiness(context.props),
  render: (context: FrameRenderContext<ImagePlacementProps>) => {
    const props = assertContentComponentParams("content.image", context.props);
    return renderImagePlacement(
      props,
      context.frame,
      props.durationInFrames ?? DEFAULT_DURATION_FRAMES,
      activeContentImageRegistry,
    );
  },
});

/** `content.css3d`: bounded 3D transforms of a content plane. */
export const contentCss3dComponent = defineFrameComponent<Css3dComponentProps>({
  id: "content.css3d",
  version: CONTENT_COMPONENT_VERSION,
  source: "function contentCss3d(context) { return renderCss3d(context); }",
  readiness: (context: FrameRenderContext<Css3dComponentProps>) => contentReadiness(context.props),
  render: (context: FrameRenderContext<Css3dComponentProps>) => {
    const props = assertContentComponentParams("content.css3d", context.props);
    return renderCss3d(props, context.frame, props.durationInFrames ?? DEFAULT_DURATION_FRAMES);
  },
});

/** Every registered FP37 component, keyed by id (for the host / fixture). */
export const CONTENT_COMPONENTS: Readonly<Record<ContentComponentId, FrameComponent>> =
  Object.freeze({
    "content.code": contentCodeComponent as unknown as FrameComponent,
    "content.terminal": contentTerminalComponent as unknown as FrameComponent,
    "content.chart": contentChartComponent as unknown as FrameComponent,
    "content.architecture": contentArchitectureComponent as unknown as FrameComponent,
    "content.image": contentImageComponent as unknown as FrameComponent,
    "content.css3d": contentCss3dComponent as unknown as FrameComponent,
  });

/* ------------------------------------------------------- fail-closed negatives */

/** Reads a wall clock; the FP09 purity guard refuses it fail-closed. */
export const contentWallClockComponent: FrameComponent = {
  id: "content.wallclock",
  version: CONTENT_COMPONENT_VERSION,
  readiness: () => ({ ready: true, pending: [] }),
  render: () => (globalThis as unknown as { Date: { now(): number } }).Date.now(),
};

/** Calls `fetch`; the purity guard refuses it fail-closed (I-7). */
export const contentNetworkComponent: FrameComponent = {
  id: "content.network",
  version: CONTENT_COMPONENT_VERSION,
  readiness: () => ({ ready: true, pending: [] }),
  render: () =>
    (globalThis as unknown as { fetch(url: string): unknown }).fetch(
      "https://example.invalid/fp37",
    ),
};

/** Loads an external image; the extended purity guard refuses it fail-closed. */
export const contentExternalImageComponent: FrameComponent = {
  id: "content.external-image",
  version: CONTENT_COMPONENT_VERSION,
  readiness: () => ({ ready: true, pending: [] }),
  render: () => {
    const ImageCtor = (globalThis as unknown as { Image: new () => { src: string } }).Image;
    const image = new ImageCtor();
    image.src = "https://cdn.example.com/fp37.png";
    return null;
  },
};

/** Declares its resources not ready; the contract refuses it fail-closed. */
export const contentNotReadyComponent: FrameComponent = {
  id: "content.not-ready",
  version: CONTENT_COMPONENT_VERSION,
  readiness: () => ({ ready: false, pending: ["fonts"] }),
  render: () => null,
};

export { contentReadiness };
export { FP37_CHECKER_HASH, FP37_TILE_HASH } from "./assets.js";
