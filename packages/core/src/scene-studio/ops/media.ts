import { MEDIA_TICKS_PER_FRAME, mediaDuration, mediaSourceTick, type SceneLayer } from "../fp52.js";
import { StudioError } from "../errors.js";
import type { Op } from "./types.js";

type ClipEdit = Extract<Op, { t: "clip.trim" | "clip.split" | "clip.speed" | "clip.move" }>;

/** Expand into the existing atomic journal vocabulary, preserving undo, redo and conflict detection. */
export function mediaEditOperations(layer: SceneLayer, op: ClipEdit): readonly Op[] {
  if (layer.kind !== "media" || !("sourceRef" in layer.source)) {
    throw new StudioError("bad-op", layer.layerId, "select a media clip");
  }
  const source = layer.source;
  const { comp, layerId } = op;
  const set = (path: string, to: number): Op => ({ t: "field.set", comp, layerId, path, to });
  const sourceAt = (frame: number): number => mediaSourceTick(source, frame - layer.inFrame);
  switch (op.t) {
    case "clip.trim": {
      if (
        !Number.isInteger(op.inFrame) ||
        !Number.isInteger(op.outFrame) ||
        op.inFrame < layer.inFrame ||
        op.outFrame > layer.outFrame ||
        op.outFrame <= op.inFrame
      ) {
        throw new StudioError("bad-op", layerId, "trim must retain a nonempty part of the clip");
      }
      return [
        set("source.sourceIn", sourceAt(op.inFrame)),
        set("source.sourceOut", Math.min(sourceAt(op.outFrame), source.sourceOut)),
        set("inFrame", op.inFrame),
        set("outFrame", op.outFrame),
      ];
    }
    case "clip.split": {
      if (!Number.isInteger(op.frame) || op.frame <= layer.inFrame || op.frame >= layer.outFrame) {
        throw new StudioError("bad-op", layerId, "split must fall inside the clip");
      }
      const cut = sourceAt(op.frame);
      const { layerId: previousId, ...rest } = layer;
      return [
        set("source.sourceOut", cut),
        set("outFrame", op.frame),
        {
          t: "layer.add",
          comp,
          afterId: previousId,
          layer: {
            ...rest,
            inFrame: op.frame,
            source: { ...source, sourceIn: cut },
            ...(op.rightId === undefined ? {} : { layerId: op.rightId }),
          },
        },
      ];
    }
    case "clip.speed": {
      const rateMilli = Math.round(op.rate * MEDIA_TICKS_PER_FRAME);
      if (
        !Number.isFinite(op.rate) ||
        rateMilli < 1 ||
        rateMilli > 16000 ||
        Math.abs(op.rate * MEDIA_TICKS_PER_FRAME - rateMilli) > 1e-8
      ) {
        throw new StudioError(
          "bad-op",
          layerId,
          "playback rate must be 0.001–16 in steps of 0.001",
        );
      }
      return [
        set("source.rateMilli", rateMilli),
        set("outFrame", layer.inFrame + mediaDuration({ ...source, rateMilli })),
      ];
    }
    case "clip.move":
      return [
        set("source.track", op.track),
        set("inFrame", op.inFrame),
        set("outFrame", op.inFrame + layer.outFrame - layer.inFrame),
      ];
  }
}
