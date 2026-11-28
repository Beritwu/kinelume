// FP52-motion-scene-evaluator §6 item 1: the closed `motion.scene` version-1
// document contract and the marker shape.
//
// L0 scope only: `shape` and `text` layers, five transform tracks, keyframes with
// `hold` / `linear` / `bezier` / `spring`, ordered `blur` / `drop-shadow` / `glow`
// effects and an alpha matte. No asset, URL or path field exists in version 1.
// The document is plain JSON data and is never evaluated as code (I-1/I-9).

export const MOTION_SCENE_CAPABILITY_ID = "motion.scene";
export const MOTION_SCENE_CAPABILITY_VERSION = "1";

/** A two- or one-dimensional numeric track value. */
export type SceneVector = number | readonly number[];

export interface SceneBezierHandles {
  readonly outSpeed?: SceneVector;
  readonly outInfluence?: number;
  readonly inSpeed?: SceneVector;
  readonly inInfluence?: number;
}

export interface SceneSpring {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

export type SceneInterpolation = "hold" | "linear" | "bezier" | "spring";

export interface SceneKeyframe {
  readonly keyId: string;
  readonly frame: number;
  readonly value: SceneVector;
  readonly interp: SceneInterpolation;
  readonly bezier?: SceneBezierHandles;
  readonly spring?: SceneSpring;
}

export type SceneTrack =
  | { readonly kind: "static"; readonly value: SceneVector }
  | { readonly kind: "keyframes"; readonly keys: readonly SceneKeyframe[] };

export interface SceneTransform {
  readonly position?: SceneTrack;
  readonly scale?: SceneTrack;
  readonly rotation?: SceneTrack;
  readonly anchor?: SceneTrack;
  readonly opacity?: SceneTrack;
}

export interface SceneBlurEffect {
  readonly effectId: string;
  readonly kind: "blur";
  readonly radius: SceneTrack;
}

export interface SceneDropShadowEffect {
  readonly effectId: string;
  readonly kind: "drop-shadow";
  readonly dx: number;
  readonly dy: number;
  readonly blur: number;
  readonly color: string;
  readonly opacity?: number;
}

export interface SceneGlowEffect {
  readonly effectId: string;
  readonly kind: "glow";
  readonly radius: SceneTrack;
  readonly intensity: SceneTrack;
  readonly color?: string;
}

export type SceneEffect = SceneBlurEffect | SceneDropShadowEffect | SceneGlowEffect;

export interface SceneRectSource {
  readonly shape: "rect";
  readonly w: number;
  readonly h: number;
  readonly fill?: string;
  readonly stroke?: string;
  readonly strokeWidth?: number;
  readonly radius?: number;
}

export interface SceneEllipseSource {
  readonly shape: "ellipse";
  readonly w: number;
  readonly h: number;
  readonly fill?: string;
  readonly stroke?: string;
  readonly strokeWidth?: number;
}

export interface SceneTextSource {
  readonly text: string;
  readonly fontSize: number;
  readonly fontWeight?: number;
  readonly fontFamily?: string;
  readonly fill: string;
  readonly align?: "left" | "center";
}

/** Source timing is expressed in thousandths of a frame at the scene fps. */
export interface SceneMediaSource {
  readonly sourceRef: string;
  readonly mediaKind: "video" | "image" | "audio";
  readonly sourceIn: number;
  readonly sourceOut: number;
  readonly rateMilli: number;
  readonly track: number;
  readonly w: number;
  readonly h: number;
  readonly gain?: number;
}

export type SceneSource = SceneRectSource | SceneEllipseSource | SceneTextSource | SceneMediaSource;

export interface SceneMatte {
  readonly mode: "alpha" | "alphaInverted";
  readonly source: string;
}

export interface SceneLayer {
  readonly layerId: string;
  readonly kind: "shape" | "text" | "media";
  readonly parent?: string;
  readonly inFrame: number;
  readonly outFrame: number;
  readonly transform: SceneTransform;
  readonly matte?: SceneMatte;
  readonly effects: readonly SceneEffect[];
  readonly source: SceneSource;
}

export interface SceneComposition {
  readonly width: number;
  readonly height: number;
  readonly durationFrames: number;
  readonly layers: readonly SceneLayer[];
}

export interface MotionScene {
  readonly sceneVersion: "1";
  readonly fps: number;
  readonly compositions: Readonly<Record<string, SceneComposition>>;
  readonly nextLayerSeq: number;
}

/** The persisted capability params of a `motion.scene` invocation. */
export interface SceneMarker {
  readonly kind: "scene-ref";
  readonly sceneRef: string;
  readonly sceneBytes: number;
  readonly sceneVersion: "1";
}

/** The reference form accepted on write (an explicit rebind). */
export interface SceneReference {
  readonly kind: "scene-ref";
  readonly sceneRef: string;
}

export type SceneMatrix = readonly [number, number, number, number, number, number];

export interface RenderedEffect {
  readonly kind: "blur" | "drop-shadow" | "glow";
  readonly radius?: number;
  readonly intensity?: number;
  readonly color?: string;
  readonly dx?: number;
  readonly dy?: number;
  readonly blur?: number;
  readonly opacity?: number;
}

export interface RenderedNode {
  readonly layerId: string;
  readonly kind: "shape" | "text" | "media";
  readonly matrix: SceneMatrix;
  readonly opacity: number;
  readonly effects: readonly RenderedEffect[];
  readonly source: Readonly<Record<string, unknown>>;
  readonly matte?: {
    readonly mode: "alpha" | "alphaInverted";
    readonly node: RenderedNode;
  };
}

export interface RenderTree {
  readonly width: number;
  readonly height: number;
  readonly frame: number;
  readonly layers: readonly RenderedNode[];
}

/** Typed validator refusal codes (FP52 §9). */
export type MotionSceneErrorCode =
  | "bad-scene"
  | "unknown-field"
  | "unknown-layer"
  | "parent-cycle"
  | "bad-time-window"
  | "scene-too-large"
  | "duplicate-id"
  | "keyframe-order"
  | "unsafe-value"
  | "asset-ref-invalid";

export class MotionSceneError extends Error {
  public readonly code: MotionSceneErrorCode;
  public readonly path: string;

  public constructor(code: MotionSceneErrorCode, path: string, message: string) {
    super(`${code} at ${path}: ${message}`);
    this.name = "MotionSceneError";
    this.code = code;
    this.path = path;
  }
}
