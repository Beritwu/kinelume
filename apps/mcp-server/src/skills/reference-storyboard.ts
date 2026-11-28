import { type RgbaImage } from "@motion/core";
import {
  MOTION_SCENE_LIMITS,
  validateMotionSceneValue,
  type MotionScene,
  type SceneLayer,
} from "@motion/core/motion-scene";

export interface ReferenceTiming {
  width: number;
  height: number;
  frameCount: number;
  numerator: number;
  denominator: number;
}

export interface ReferenceShot {
  sourceStart: number;
  sourceEnd: number;
  startFrame: number;
  endFrame: number;
  referenceFrame: number;
  reviewFrame: number;
}

/** Preserve source-frame addresses separately from the integer-fps Scene Studio clock. */
export function referenceShotList(timing: ReferenceTiming, cuts: readonly number[]) {
  const { frameCount, numerator, denominator } = timing;
  const sourceFps = numerator / denominator;
  const fps = Math.ceil(sourceFps);
  if (
    ![frameCount, numerator, denominator].every((n) => Number.isSafeInteger(n) && n > 0) ||
    fps > 60 ||
    sourceFps < 1
  ) {
    throw new Error("Unsupported source frame count or rate.");
  }
  const toTimeline = (source: number) => Math.round((source * denominator * fps) / numerator);
  const boundaries = [...new Set([0, ...cuts, frameCount])].sort((a, b) => a - b);
  if (
    boundaries.length > 129 ||
    boundaries.some((n) => !Number.isSafeInteger(n) || n < 0 || n > frameCount)
  ) {
    throw new Error("Reference exceeds 128 shots or has invalid cut frames.");
  }
  const shots: ReferenceShot[] = [];
  for (let i = 1; i < boundaries.length; i++) {
    const sourceStart = boundaries[i - 1]!;
    const sourceEnd = boundaries[i]!;
    const startFrame = toTimeline(sourceStart);
    const endFrame = toTimeline(sourceEnd);
    if (endFrame - startFrame > MOTION_SCENE_LIMITS.maxFrames) {
      throw new Error("Reference shot exceeds the Scene Studio frame limit.");
    }
    const referenceFrame = sourceStart + Math.floor((sourceEnd - sourceStart - 1) / 2);
    shots.push({
      sourceStart,
      sourceEnd,
      startFrame,
      endFrame,
      referenceFrame,
      reviewFrame: Math.min(endFrame - 1, toTimeline(referenceFrame)),
    });
  }
  return { fps, durationInFrames: toTimeline(frameCount), shots };
}

// Sample the mean RGB of a regular cell. Bounded sampling keeps 4K frames inexpensive.
function sampleColor(
  image: RgbaImage,
  left: number,
  top: number,
  right: number,
  bottom: number,
): number[] {
  const rgb = [0, 0, 0];
  let count = 0;
  for (let y = top; y < bottom; y += Math.max(1, Math.ceil((bottom - top) / 12))) {
    for (let x = left; x < right; x += Math.max(1, Math.ceil((right - left) / 12))) {
      for (let channel = 0; channel < 3; channel++) {
        rgb[channel] = rgb[channel]! + image.rgba[(y * image.width + x) * 4 + channel]!;
      }
      count++;
    }
  }
  return rgb.map((sum) => Math.round(sum / count));
}

/** Reconstruct editable flat-colour regions, coalescing neighboring strips into one layer. */
export function draftReferenceScene(
  image: RgbaImage,
  fps: number,
  durationFrames: number,
): MotionScene {
  const columns = Math.min(12, image.width);
  const rows = Math.min(8, image.height);
  const xEdge = (col: number) => Math.floor((col * image.width) / columns);
  const yEdge = (row: number) => Math.floor((row * image.height) / rows);
  const palette: number[][] = [];
  const labels = Array.from({ length: rows }, (_, row) =>
    Array.from({ length: columns }, (_, col) => {
      const rgb = sampleColor(image, xEdge(col), yEdge(row), xEdge(col + 1), yEdge(row + 1));
      const label = palette.findIndex((color) =>
        color.every((v, i) => Math.abs(v - rgb[i]!) <= 12),
      );
      if (label >= 0) return label;
      palette.push(rgb);
      return palette.length - 1;
    }),
  );
  const counts = Array.from({ length: palette.length }, () => 0);
  for (const row of labels) for (const label of row) counts[label] = counts[label]! + 1;
  const background = counts.indexOf(Math.max(...counts));
  const hex = (label: number) =>
    "#" + palette[label]!.map((v) => v.toString(16).padStart(2, "0")).join("");
  const layers: SceneLayer[] = [
    {
      layerId: "background",
      kind: "shape",
      inFrame: 0,
      outFrame: durationFrames,
      transform: {},
      effects: [],
      source: { shape: "rect", w: image.width, h: image.height, fill: hex(background) },
    },
  ];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const label = labels[row]![col]!;
      if (label < 0 || label === background) continue;
      let right = col + 1;
      while (right < columns && labels[row]![right] === label) right++;
      let bottom = row + 1;
      while (bottom < rows && labels[bottom]!.slice(col, right).every((value) => value === label))
        bottom++;
      for (let i = row; i < bottom; i++) labels[i]!.fill(-1, col, right);
      const fill = hex(label);
      layers.push({
        layerId: `region-${layers.length + 1}`,
        kind: "shape",
        inFrame: 0,
        outFrame: durationFrames,
        transform: { position: { kind: "static", value: [xEdge(col), yEdge(row)] } },
        effects: [],
        source: {
          shape: "rect",
          w: xEdge(right) - xEdge(col),
          h: yEdge(bottom) - yEdge(row),
          fill,
        },
      });
    }
  }
  const scene: MotionScene = {
    sceneVersion: "1",
    fps,
    nextLayerSeq: layers.length + 1,
    compositions: { main: { width: image.width, height: image.height, durationFrames, layers } },
  };
  validateMotionSceneValue(scene);
  return scene;
}

function similarFill(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  return [1, 3, 5].every(
    (offset) =>
      Math.abs(
        Number.parseInt(a.slice(offset, offset + 2), 16) -
          Number.parseInt(b.slice(offset, offset + 2), 16),
      ) <= 12,
  );
}

/** Follow uniquely coloured, constant-size regions seen in every sample. Repeated colours
 * are ambiguous (for example several labels) and retain their measured midpoint pose. */
export function fitReferenceMotion(
  middle: MotionScene,
  samples: readonly { frame: number; scene: MotionScene }[],
): MotionScene {
  if (samples.length < 2) return middle;
  const main = middle.compositions.main!;
  const layers = main.layers.map((layer): SceneLayer => {
    if (layer.layerId === "background" || !("shape" in layer.source)) return layer;
    const origin = layer.source;
    const keys: { keyId: string; frame: number; value: readonly number[]; interp: "linear" }[] = [];
    for (const sample of samples) {
      const matches = sample.scene.compositions.main!.layers.filter(
        (candidate) =>
          candidate.layerId !== "background" &&
          "shape" in candidate.source &&
          similarFill(candidate.source.fill, origin.fill) &&
          candidate.source.w === origin.w &&
          candidate.source.h === origin.h,
      );
      const pos = matches[0]?.transform.position;
      if (matches.length !== 1 || pos?.kind !== "static" || !Array.isArray(pos.value)) return layer;
      keys.push({
        keyId: `p-${layer.layerId}-${sample.frame}`,
        frame: sample.frame,
        value: pos.value,
        interp: "linear" as const,
      });
    }
    if (
      keys.every((key) => key.value[0] === keys[0]!.value[0] && key.value[1] === keys[0]!.value[1])
    )
      return layer;
    return { ...layer, transform: { ...layer.transform, position: { kind: "keyframes", keys } } };
  });
  const scene = { ...middle, compositions: { main: { ...main, layers } } };
  validateMotionSceneValue(scene);
  return scene;
}

export function frameDifference(reference: RgbaImage, candidate: RgbaImage): number {
  if (reference.width !== candidate.width || reference.height !== candidate.height) {
    throw new Error("Reference and rendered frame sizes differ.");
  }
  let sum = 0;
  for (let i = 0; i < reference.rgba.length; i += 4) {
    for (let c = 0; c < 3; c++) sum += Math.abs(reference.rgba[i + c]! - candidate.rgba[i + c]!);
  }
  return sum / (reference.width * reference.height * 3 * 255);
}
