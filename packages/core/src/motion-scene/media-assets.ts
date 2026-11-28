import { createCasByteStore, readAsset, type ProjectStoreConnection } from "@motion/project-store";
import { MotionSceneDeliveryError } from "./errors.js";
import type { MotionScene, SceneMediaSource } from "./types.js";

const MIME = {
  image: ["image/png", "image/jpeg", "image/webp", "image/gif"],
  video: ["video/mp4", "video/webm"],
  audio: ["audio/wav", "audio/x-wav", "audio/wave"],
} as const;
const MAX_PAYLOAD = 32 * 1024 * 1024;

export function sceneMediaSources(scene: MotionScene): SceneMediaSource[] {
  return Object.values(scene.compositions).flatMap((composition) =>
    composition.layers.flatMap((layer) =>
      layer.kind === "media" && "sourceRef" in layer.source ? [layer.source] : [],
    ),
  );
}

/** Only project-admitted, licensed bytes can reach either browser. */
export function resolveSceneMedia(
  connection: ProjectStoreConnection,
  casRoot: string,
  projectId: string,
  scene: MotionScene,
): Record<string, string> {
  const result: Record<string, string> = {};
  const sources = sceneMediaSources(scene);
  if (sources.length === 0) return result;
  const store = createCasByteStore(connection, casRoot);
  let total = 0;
  for (const source of sources) {
    const asset = readAsset(connection, projectId, source.sourceRef);
    if (
      !asset ||
      (asset.kind !== source.mediaKind &&
        !(source.mediaKind === "image" && asset.kind === "brand")) ||
      !asset.license?.trim() ||
      !asset.mediaType ||
      !(MIME[source.mediaKind] as readonly string[]).includes(asset.mediaType) ||
      asset.sizeBytes == null
    ) {
      throw new MotionSceneDeliveryError(
        "motion-scene-bytes-unavailable",
        "Clip source must be admitted, licensed and of the requested media type",
      );
    }
    if (result[source.sourceRef] !== undefined) continue;
    total += asset.sizeBytes;
    if (total > MAX_PAYLOAD)
      throw new MotionSceneDeliveryError(
        "motion-scene-bytes-unavailable",
        "Scene media exceeds the 32 MiB browser transfer limit",
      );
    const bytes = store.readObject(source.sourceRef);
    if (bytes.length !== asset.sizeBytes)
      throw new MotionSceneDeliveryError(
        "motion-scene-bytes-unavailable",
        "Clip source length differs from admission",
      );
    result[source.sourceRef] =
      `data:${asset.mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
  }
  return result;
}
