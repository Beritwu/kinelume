// ACR-SCENE-STUDIO-001: ST-03 operation and record types.
import type {
  MotionScene,
  SceneComposition,
  SceneEffect,
  SceneKeyframe,
  SceneLayer,
  SceneVector,
} from "../fp52.js";
import type { Json } from "../json.js";

export type TransformProp = "position" | "scale" | "rotation" | "anchor" | "opacity";
export type KeyField = "frame" | "value" | "interp" | "bezier" | "spring";

/** A layer to add; `layerId` omitted means "allocate from nextLayerSeq". */
export type LayerSeed = Omit<SceneLayer, "layerId"> & { readonly layerId?: string };

/**
 * Input operations. Every operation addresses objects by stable id
 * (layerId / keyId / effectId), never by array index, and carries `comp`.
 * `afterId: null` means "first"; an omitted `afterId` on an add means "last".
 */
export type Op =
  | {
      readonly t: "clip.trim";
      readonly comp: string;
      readonly layerId: string;
      readonly inFrame: number;
      readonly outFrame: number;
    }
  | {
      readonly t: "clip.split";
      readonly comp: string;
      readonly layerId: string;
      readonly frame: number;
      readonly rightId?: string;
    }
  | {
      readonly t: "clip.speed";
      readonly comp: string;
      readonly layerId: string;
      readonly rate: number;
    }
  | {
      readonly t: "clip.move";
      readonly comp: string;
      readonly layerId: string;
      readonly inFrame: number;
      readonly track: number;
    }
  | {
      readonly t: "layer.add";
      readonly comp: string;
      readonly layer: LayerSeed;
      readonly afterId?: string | null;
    }
  | { readonly t: "layer.remove"; readonly comp: string; readonly layerId: string }
  | {
      readonly t: "layer.move";
      readonly comp: string;
      readonly layerId: string;
      readonly afterId: string | null;
    }
  | {
      readonly t: "layer.reparent";
      readonly comp: string;
      readonly layerId: string;
      readonly parent: string | null;
    }
  | {
      readonly t: "field.set";
      readonly comp: string;
      readonly layerId: string;
      readonly path: string;
      readonly to: Json;
    }
  | {
      readonly t: "track.setStatic";
      readonly comp: string;
      readonly layerId: string;
      readonly prop: TransformProp;
      readonly value: SceneVector;
    }
  | {
      readonly t: "track.toKeyframes";
      readonly comp: string;
      readonly layerId: string;
      readonly prop: TransformProp;
      readonly keyId: string;
      readonly frame: number;
    }
  | {
      readonly t: "key.add";
      readonly comp: string;
      readonly layerId: string;
      readonly prop: TransformProp;
      readonly key: SceneKeyframe;
    }
  | {
      readonly t: "key.remove";
      readonly comp: string;
      readonly layerId: string;
      readonly prop: TransformProp;
      readonly keyId: string;
    }
  | {
      readonly t: "key.set";
      readonly comp: string;
      readonly layerId: string;
      readonly prop: TransformProp;
      readonly keyId: string;
      readonly field: KeyField;
      readonly to: Json;
    }
  | {
      readonly t: "key.moveFrames";
      readonly comp: string;
      readonly layerId: string;
      readonly prop: TransformProp;
      readonly keyIds: readonly string[];
      readonly delta: number;
    }
  | {
      readonly t: "matte.set";
      readonly comp: string;
      readonly layerId: string;
      readonly matte: { readonly mode: "alpha" | "alphaInverted"; readonly source: string } | null;
    }
  | {
      readonly t: "effect.add";
      readonly comp: string;
      readonly layerId: string;
      readonly effect: SceneEffect;
      readonly afterId?: string | null;
    }
  | {
      readonly t: "effect.remove";
      readonly comp: string;
      readonly layerId: string;
      readonly effectId: string;
    }
  | {
      readonly t: "effect.set";
      readonly comp: string;
      readonly layerId: string;
      readonly effectId: string;
      readonly to: SceneEffect;
    }
  | {
      readonly t: "effect.move";
      readonly comp: string;
      readonly layerId: string;
      readonly effectId: string;
      readonly afterId: string | null;
    }
  | {
      readonly t: "comp.set";
      readonly comp: string;
      readonly path: "width" | "height" | "durationFrames";
      readonly to: number;
    }
  | { readonly t: "comp.add"; readonly comp: string; readonly composition: SceneComposition }
  | { readonly t: "comp.remove"; readonly comp: string }
  | { readonly t: "scene.set"; readonly path: "fps"; readonly to: number }
  | { readonly t: "batch"; readonly ops: readonly Op[]; readonly groupId?: string };

/**
 * Applied records. They carry `from`/`to` (never a blindly writable inverse):
 * the journal stores what changed, undo recomputes from the current value.
 * `null` in `from`/`to` means "absent".
 */
export type Rec =
  | {
      readonly r: "layer.add";
      readonly comp: string;
      readonly layerId: string;
      readonly layer: SceneLayer;
      readonly afterId: string | null;
    }
  | {
      readonly r: "layer.remove";
      readonly comp: string;
      readonly layerId: string;
      readonly layer: SceneLayer;
      readonly afterId: string | null;
    }
  | {
      readonly r: "layer.move";
      readonly comp: string;
      readonly layerId: string;
      readonly fromAfter: string | null;
      readonly toAfter: string | null;
    }
  | {
      readonly r: "field.set";
      readonly comp: string;
      readonly layerId: string;
      readonly path: string;
      readonly from: Json;
      readonly to: Json;
    }
  | {
      readonly r: "key.add";
      readonly comp: string;
      readonly layerId: string;
      readonly prop: TransformProp;
      readonly key: SceneKeyframe;
    }
  | {
      readonly r: "key.remove";
      readonly comp: string;
      readonly layerId: string;
      readonly prop: TransformProp;
      readonly key: SceneKeyframe;
    }
  | {
      readonly r: "key.set";
      readonly comp: string;
      readonly layerId: string;
      readonly prop: TransformProp;
      readonly keyId: string;
      readonly field: KeyField;
      readonly from: Json;
      readonly to: Json;
    }
  | {
      readonly r: "effect.add";
      readonly comp: string;
      readonly layerId: string;
      readonly effect: SceneEffect;
      readonly afterId: string | null;
    }
  | {
      readonly r: "effect.remove";
      readonly comp: string;
      readonly layerId: string;
      readonly effect: SceneEffect;
      readonly afterId: string | null;
    }
  | {
      readonly r: "effect.set";
      readonly comp: string;
      readonly layerId: string;
      readonly effectId: string;
      readonly from: SceneEffect;
      readonly to: SceneEffect;
    }
  | {
      readonly r: "effect.move";
      readonly comp: string;
      readonly layerId: string;
      readonly effectId: string;
      readonly fromAfter: string | null;
      readonly toAfter: string | null;
    }
  | {
      readonly r: "comp.set";
      readonly comp: string;
      readonly path: "width" | "height" | "durationFrames";
      readonly from: number;
      readonly to: number;
    }
  | { readonly r: "comp.add"; readonly comp: string; readonly composition: SceneComposition }
  | { readonly r: "comp.remove"; readonly comp: string; readonly composition: SceneComposition }
  | { readonly r: "scene.set"; readonly path: "fps"; readonly from: number; readonly to: number }
  | { readonly r: "seq.set"; readonly from: number; readonly to: number };

export interface ApplyResult {
  readonly scene: MotionScene;
  readonly recs: readonly Rec[];
  /** Canonical bytes of the validated result (empty when validation was skipped). */
  readonly canonicalBytes: string;
  /** True when a `key.moveFrames` delta was clamped by an unselected neighbour. */
  readonly clamped: boolean;
}

export interface ApplyOptions {
  /** Validate the result with FP52 (default true). Turn off only for large synthetic timing runs. */
  readonly validate?: boolean;
  /** Replaying recorded recs: also require every `from` to equal the current value. */
  readonly strict?: boolean;
}
