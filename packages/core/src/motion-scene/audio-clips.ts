import { join } from "node:path";
import {
  createCasByteStore,
  putAudioDocument,
  putEditedWave,
  recordEdge,
  type AudioClip,
  type AudioDocument,
  type ProjectStoreConnection,
} from "@motion/project-store";
import type { AudioDeliveryRequest, AudioDeliveryTrack } from "../export-orchestration/contract.js";
import { MEDIA_TICKS_PER_FRAME, mediaSourceTick } from "./media-time.js";
import type { MotionScene, SceneMediaSource } from "./types.js";

/** Sample the PCM source on the same clock as Studio and the Remotion picture. */
export function renderClipWave(
  bytes: Uint8Array,
  source: SceneMediaSource,
  duration: number,
  fps: number,
): Buffer {
  const wav = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    wav.length < 44 ||
    wav.toString("ascii", 0, 4) !== "RIFF" ||
    wav.toString("ascii", 8, 12) !== "WAVE"
  )
    throw new Error("Clip audio requires PCM16 WAVE");
  let channels = 0,
    sampleRate = 0,
    dataOffset = 0,
    dataLength = 0;
  for (let pos = 12; pos + 8 <= wav.length;) {
    const kind = wav.toString("ascii", pos, pos + 4);
    const length = wav.readUInt32LE(pos + 4);
    const start = pos + 8;
    if (start + length > wav.length) throw new Error("Truncated WAVE chunk");
    if (kind === "fmt ") {
      if (length < 16 || wav.readUInt16LE(start) !== 1 || wav.readUInt16LE(start + 14) !== 16)
        throw new Error("Clip audio requires integer PCM16 WAVE");
      channels = wav.readUInt16LE(start + 2);
      sampleRate = wav.readUInt32LE(start + 4);
      if (
        (channels !== 1 && channels !== 2) ||
        sampleRate < 8000 ||
        sampleRate > 192000 ||
        wav.readUInt16LE(start + 12) !== channels * 2
      )
        throw new Error("Unsupported PCM channel layout or sample rate");
    } else if (kind === "data") {
      dataOffset = start;
      dataLength = length;
    }
    pos = start + length + (length % 2);
  }
  if (!channels || !sampleRate || !dataOffset || dataLength % (channels * 2))
    throw new Error("Incomplete WAVE");
  const available = dataLength / (channels * 2);
  const samplesPerTick = sampleRate / (fps * MEDIA_TICKS_PER_FRAME);
  if (source.sourceOut * samplesPerTick > available + 0.001)
    throw new Error("Clip exceeds measured source audio");
  const frames = Math.ceil((duration * sampleRate) / fps);
  const size = frames * channels * 2;
  if (!Number.isSafeInteger(size) || size < 2 || size > 32 * 1024 * 1024)
    throw new Error("Edited WAV clip exceeds 32 MiB");
  const output = Buffer.alloc(44 + size);
  output.write("RIFF");
  output.writeUInt32LE(36 + size, 4);
  output.write("WAVEfmt ", 8);
  output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20);
  output.writeUInt16LE(channels, 22);
  output.writeUInt32LE(sampleRate, 24);
  output.writeUInt32LE(sampleRate * channels * 2, 28);
  output.writeUInt16LE(channels * 2, 32);
  output.writeUInt16LE(16, 34);
  output.write("data", 36);
  output.writeUInt32LE(size, 40);
  for (let i = 0; i < frames; i++) {
    const tick = mediaSourceTick(source, (i * fps) / sampleRate);
    if (tick >= source.sourceOut) break;
    const sample = Math.min(available - 1, tick * samplesPerTick);
    const a = Math.floor(sample);
    const b = Math.min(available - 1, Math.ceil(source.sourceOut * samplesPerTick) - 1, a + 1);
    for (let ch = 0; ch < channels; ch++) {
      const first = wav.readInt16LE(dataOffset + (a * channels + ch) * 2);
      const next = wav.readInt16LE(dataOffset + (b * channels + ch) * 2);
      output.writeInt16LE(
        Math.round(first + (sample - a) * (next - first)),
        44 + (i * channels + ch) * 2,
      );
    }
  }
  return output;
}

export function prepareClipAudio(
  connection: ProjectStoreConnection,
  casRoot: string,
  projectId: string,
  revisionId: string,
  scenes: readonly { id: string; offset: number; scene: MotionScene }[],
  fps: number,
  base?: AudioDeliveryRequest,
): AudioDeliveryRequest | null {
  const store = createCasByteStore(connection, casRoot);
  const tracks: AudioDeliveryTrack[] = [];
  const lanes = new Map<string, AudioClip[]>();
  for (const { id, offset, scene } of scenes) {
    for (const layer of scene.compositions.main?.layers ?? []) {
      const source = layer.source;
      if (layer.kind !== "media" || !("sourceRef" in source) || source.mediaKind !== "audio")
        continue;
      const duration = layer.outFrame - layer.inFrame;
      const record = putEditedWave(
        connection,
        casRoot,
        renderClipWave(store.readObject(source.sourceRef), source, duration, fps),
      );
      if (record.contentHash !== source.sourceRef)
        recordEdge(connection, {
          fromNodeKind: "asset",
          fromNodeId: source.sourceRef,
          toNodeKind: "asset",
          toNodeId: record.contentHash,
          edgeKind: "data",
          revisionId,
        });
      const startFrame = offset + layer.inFrame;
      tracks.push({
        casRef: record.contentHash,
        path: join(casRoot, record.fsRelativePath),
        startSeconds: startFrame / fps,
        gain: source.gain ?? 1,
      });
      const laneId = `studio-${Buffer.from(id).toString("base64url")}-${source.track}`;
      const lane = lanes.get(laneId) ?? [];
      lane.push({
        sourceRef: record.contentHash,
        startFrame,
        durationInFrames: duration,
        gain: source.gain ?? 1,
      });
      lanes.set(laneId, lane);
    }
  }
  if (!tracks.length) return null;
  const previous =
    base === undefined
      ? []
      : (
          JSON.parse(
            Buffer.from(store.readObject(base.audioDocumentRef)).toString("utf8"),
          ) as AudioDocument
        ).tracks;
  const document: AudioDocument = {
    schemaVersion: "0.1",
    tracks: [
      ...previous,
      ...Array.from(lanes, ([id, clips]) => ({ id, kind: "effect" as const, clips })),
    ],
  };
  return {
    audioDocumentRef: putAudioDocument(connection, casRoot, { projectId, document }).ref,
    tracks: [...(base?.tracks ?? []), ...tracks],
    keepSourceAudio: false,
  };
}
