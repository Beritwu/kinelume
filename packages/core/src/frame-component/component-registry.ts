// FP10-component-fold-in-canvas-p5-svg-gsap — registered component ids and their
// typed props (ACR-FACTORY-C-HOST-001 §6 items 1 and 5; node document §9
// "Registered component ids (canvas, p5, svg, gsap) with typed props; scene-source
// registry lookup by hash").
//
// The single Remotion host materializes frame-pure components. This module fixes
// the closed set of ids FP10 registers and the DOM-free, data-only prop shape of
// each, so a host binding refers to a component by a flat id plus typed values —
// never inline code (I-1/I-2). Canvas and p5 draw a registered scene source (a
// `sha256:` address into the scene-source registry); SVG and GSAP are pure data
// (shapes and tweens) evaluated against the host virtual clock.

import { CONTENT_COMPONENT_IDS, isContentComponentId } from "./content-components.js";
import { VCG_COMPONENT_IDS, isVcgComponentId } from "./vcg-components.js";

/** The component ids FP10 registers inside the single composition host. */
export const REGISTERED_COMPONENT_IDS = ["canvas", "p5", "svg", "gsap"] as const;

/** One member of {@link REGISTERED_COMPONENT_IDS}. */
export type RegisteredComponentId = (typeof REGISTERED_COMPONENT_IDS)[number];

/** Runtime membership test for {@link RegisteredComponentId}. */
export function isRegisteredComponentId(value: unknown): value is RegisteredComponentId {
  return (
    typeof value === "string" && (REGISTERED_COMPONENT_IDS as readonly string[]).includes(value)
  );
}

/** The version of every FP10 component (part of the AI-09 target identity). */
export const REGISTERED_COMPONENT_VERSION = "1";

/**
 * Props of the Canvas component.
 *
 * `sceneSourceHash` is a `sha256:<hex>` address into the scene-source registry
 * (never source text); the component refuses an unregistered address.
 */
export interface CanvasComponentProps {
  readonly sceneSourceHash: string;
  readonly width: number;
  readonly height: number;
  readonly background?: string;
}

/**
 * Props of the p5 component.
 *
 * `sketchSourceHash` addresses a registered p5-style sketch source; the component
 * runs it with the host seeded rng and `noLoop` (one step per rendered frame).
 */
export interface P5ComponentProps {
  readonly sketchSourceHash: string;
  readonly width: number;
  readonly height: number;
  readonly background?: string;
}

/** A pure SVG shape description (data only; no code). */
export type SvgShape =
  | {
      readonly kind: "rect";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly fill: string;
    }
  | {
      readonly kind: "circle";
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
      readonly fill: string;
    }
  | {
      readonly kind: "line";
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly stroke: string;
      readonly strokeWidth: number;
    };

/** Props of the SVG component. */
export interface SvgComponentProps {
  readonly width: number;
  readonly height: number;
  readonly background?: string;
  readonly shapes: readonly SvgShape[];
}

/** A deterministic tween driven by the host virtual clock (frame indices). */
export interface GsapTween {
  readonly property: "x" | "y" | "scale" | "rotate" | "opacity";
  readonly from: number;
  readonly to: number;
  readonly startFrame: number;
  readonly endFrame: number;
}

/** Props of the GSAP component. */
export interface GsapComponentProps {
  readonly width: number;
  readonly height: number;
  readonly background?: string;
  readonly color?: string;
  readonly size?: number;
  readonly tweens: readonly GsapTween[];
}

/** The typed props of every registered component, keyed by id. */
export interface RegisteredComponentPropsById {
  readonly canvas: CanvasComponentProps;
  readonly p5: P5ComponentProps;
  readonly svg: SvgComponentProps;
  readonly gsap: GsapComponentProps;
}

/**
 * The registered component ids whose props include a scene-source address
 * (the components that go through the scene-source gate).
 */
export const SCENE_SOURCE_COMPONENT_IDS = ["canvas", "p5"] as const;

/** One member of {@link SCENE_SOURCE_COMPONENT_IDS}. */
export type SceneSourceComponentId = (typeof SCENE_SOURCE_COMPONENT_IDS)[number];

/** The scene-source address field name shared by Canvas and p5 props. */
export const CANVAS_SCENE_SOURCE_HASH_FIELD = "sceneSourceHash";
export const P5_SCENE_SOURCE_HASH_FIELD = "sketchSourceHash";

/* ------------------------------------------- FP11: the Three.js typed pack */

// FP11-threejs-component-pack — registered Three.js component ids and their typed
// props (ACR-FACTORY-C-HOST-001 §6 item 5; node document §6 item 1, §9
// "Registered components (three.scene and related) with typed props").
//
// Three.js is retained ONLY as pre-registered typed components of the single
// Remotion host (ACR-FACTORY-C-HOST-001 §6 item 5: the model never writes scene
// code, I-1/I-2). This module fixes the closed set of ids the pack registers and
// the DOM-free, data-only prop shape of each — a host binding names a component by
// a flat id plus typed values, never inline code. `three.scene` is the
// MATERIALIZING component (it draws a WebGL frame); `three.camera`, `three.light`,
// `three.mesh` and `three.gltf` are the typed descriptor components it assembles.
// `three.gltf` addresses a reviewed asset by `sha256:<hex>` CAS content address —
// never a network URL (I-7).

/** The component ids the FP11 Three.js pack registers inside the single host. */
export const THREE_COMPONENT_IDS = [
  "three.scene",
  "three.camera",
  "three.light",
  "three.mesh",
  "three.gltf",
] as const;

/** One member of {@link THREE_COMPONENT_IDS}. */
export type ThreeComponentId = (typeof THREE_COMPONENT_IDS)[number];

/** A `three.<name>` component id is a flat dotted token: no separators/traversal. */
const THREE_COMPONENT_ID_PATTERN = /^three\.[a-z][a-z0-9-]*$/;

/** Runtime membership test for {@link ThreeComponentId} (flat, no traversal). */
export function isThreeComponentId(value: unknown): value is ThreeComponentId {
  return (
    typeof value === "string" &&
    THREE_COMPONENT_ID_PATTERN.test(value) &&
    (THREE_COMPONENT_IDS as readonly string[]).includes(value)
  );
}

/** The version of every FP11 Three.js component (part of the AI-09 target identity). */
export const THREE_COMPONENT_VERSION = "1";

/** A right-handed `[x, y, z]` triple in scene units. */
export interface ThreeVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** The mesh primitives the pack exposes (built from the core Three.js geometries). */
export type ThreeMeshKind = "box" | "sphere" | "plane" | "cone" | "torus";

/** The light kinds the pack exposes (all core Three.js lights). */
export type ThreeLightKind = "ambient" | "directional" | "point";

/** Props of the `three.camera` descriptor (a `THREE.PerspectiveCamera`). */
export interface ThreeCameraProps {
  readonly fov: number;
  readonly near: number;
  readonly far: number;
  readonly position: ThreeVec3;
  readonly lookAt: ThreeVec3;
}

/** Props of the `three.light` descriptor. */
export interface ThreeLightProps {
  readonly kind: ThreeLightKind;
  /** CSS-style hex colour, e.g. `#ffffff`. */
  readonly color: string;
  readonly intensity: number;
  /** Required for `directional`/`point`; ignored for `ambient`. */
  readonly position?: ThreeVec3;
}

/** Props of the `three.mesh` descriptor (one primitive). */
export interface ThreeMeshProps {
  readonly kind: ThreeMeshKind;
  /** CSS-style hex colour, e.g. `#4fc3f7`. */
  readonly color: string;
  readonly size: number;
  readonly position: ThreeVec3;
  readonly rotation?: ThreeVec3;
  /** Deterministic rotation speed in radians/second (driven by the virtual clock). */
  readonly spinPerSecond?: number;
}

/**
 * Props of the `three.gltf` descriptor.
 *
 * `assetHash` MUST be a `sha256:<hex>` address into the reviewed Three.js asset
 * registry (a CAS content address), never a URL: the component refuses an
 * external URL and an unregistered address fail-closed (I-7).
 */
export interface ThreeGltfProps {
  readonly assetHash: string;
  readonly position?: ThreeVec3;
  readonly spinPerSecond?: number;
  /** Optional flat material colour override, e.g. `#8bc34a`. */
  readonly color?: string;
  /**
   * Optional `sha256:<hex>` CAS address of a reviewed raw-RGBA texture applied as
   * the material map (also loaded only through CAS; never a URL).
   */
  readonly textureHash?: string;
}

/** Props of the `three.scene` component: the assembled, materialized scene graph. */
export interface ThreeSceneProps {
  readonly width: number;
  readonly height: number;
  /** CSS-style hex background/clear colour. */
  readonly background: string;
  readonly camera: ThreeCameraProps;
  readonly lights: readonly ThreeLightProps[];
  readonly meshes: readonly ThreeMeshProps[];
  readonly gltf: readonly ThreeGltfProps[];
  /**
   * Readiness input: `false` while any CAS asset (model or texture) is still
   * materializing, so the component reports not-ready and no frame is captured.
   * Defaults to `true`.
   */
  readonly assetsLoaded?: boolean;
  /**
   * The pinned GL renderer expectation. When set, the component reads the live
   * `WEBGL_debug_renderer_info` UNMASKED_RENDERER string and fails closed unless
   * it matches (the software-fallback detector). `null`/absent disables the pin.
   */
  readonly expectedRenderer?: string | null;
  /**
   * MEASUREMENT-ONLY escape hatch: accept a software rasteriser. The default
   * (`false`/absent) always refuses Chrome's silent software fallback, so a pinned
   * run fails the proof when the GPU is unavailable. It exists solely so the FP11
   * proof can capture a software frame for the hardware-vs-software comparison and
   * is never set by a production binding.
   */
  readonly allowSoftwareRenderer?: boolean;
}

/** The typed props of every FP11 Three.js component, keyed by id. */
export interface ThreeComponentPropsById {
  readonly "three.scene": ThreeSceneProps;
  readonly "three.camera": ThreeCameraProps;
  readonly "three.light": ThreeLightProps;
  readonly "three.mesh": ThreeMeshProps;
  readonly "three.gltf": ThreeGltfProps;
}

/** Every component id registered inside the single host (FP10 + FP11 + FP37 + VCG packs). */
export const ALL_FRAME_COMPONENT_IDS = [
  ...REGISTERED_COMPONENT_IDS,
  ...THREE_COMPONENT_IDS,
  ...CONTENT_COMPONENT_IDS,
  ...VCG_COMPONENT_IDS,
] as const;

/** One member of {@link ALL_FRAME_COMPONENT_IDS}. */
export type AllFrameComponentId = (typeof ALL_FRAME_COMPONENT_IDS)[number];

/** Runtime membership test for {@link ALL_FRAME_COMPONENT_IDS}. */
export function isAnyRegisteredComponentId(value: unknown): value is AllFrameComponentId {
  return (
    isRegisteredComponentId(value) ||
    isThreeComponentId(value) ||
    isContentComponentId(value) ||
    isVcgComponentId(value)
  );
}
