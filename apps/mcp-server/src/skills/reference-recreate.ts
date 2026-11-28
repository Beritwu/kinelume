import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import { decodePng } from "@motion/core";
import { MOTION_SCENE_LIMITS } from "@motion/core/motion-scene";
import {
  createStdioKinocutTransport,
  parseRationalFrameRate,
  PINNED_KINOCUT_VERSION,
} from "@motion/export-ffmpeg";

import { createMcpServerRuntime } from "../composition/root.js";
import {
  draftReferenceScene,
  fitReferenceMotion,
  frameDifference,
  referenceShotList,
  type ReferenceTiming,
} from "./reference-storyboard.js";

const limits = { timeoutMs: 120_000, maxStdoutBytes: 1024 * 1024, maxStderrBytes: 64 * 1024 };
const maxSourceBytes = 1024 ** 3;
type Transport = ReturnType<typeof createStdioKinocutTransport>;

async function referenceInfo(transport: Transport, source: string): Promise<ReferenceTiming> {
  const file = await stat(source);
  if (!file.isFile() || file.size > maxSourceBytes)
    throw new Error("Reference must be a local video up to 1 GiB.");
  const probe = await transport.probe({
    ...limits,
    operation: "probe",
    inputPath: source,
    exact: true,
  });
  if (
    probe.timedOut ||
    probe.exitCode !== 0 ||
    probe.kinocutVersion !== PINNED_KINOCUT_VERSION ||
    !probe.capabilities?.exactProbe
  ) {
    throw new Error("Reference analysis requires the pinned Kinocut exact-probe build.");
  }
  const result = JSON.parse(probe.stdout) as { success?: boolean; data?: Record<string, unknown> };
  const data = result.data;
  const rate = parseRationalFrameRate(data?.r_frame_rate);
  const average = parseRationalFrameRate(data?.avg_frame_rate);
  if (
    !result.success ||
    !data ||
    data.frame_count_source !== "decoded" ||
    !rate ||
    !average ||
    rate.numerator * average.denominator !== average.numerator * rate.denominator
  ) {
    throw new Error("A decoded constant-frame-rate reference is required for frame matching.");
  }
  for (const dimension of [data.width, data.height]) {
    if (
      typeof dimension !== "number" ||
      !Number.isSafeInteger(dimension) ||
      dimension < 1 ||
      dimension > MOTION_SCENE_LIMITS.maxDimension
    ) {
      throw new Error("Reference dimensions exceed Scene Studio limits.");
    }
  }
  if (
    typeof data.frame_count !== "number" ||
    !Number.isSafeInteger(data.frame_count) ||
    data.frame_count < 1
  ) {
    throw new Error("Kinocut returned no decoded frame count.");
  }
  return {
    width: Number(data.width),
    height: Number(data.height),
    frameCount: data.frame_count,
    ...rate,
  };
}

async function extractFrame(
  transport: Transport,
  inputPath: string,
  timeSeconds: number,
  outputPath: string,
) {
  const response = await transport.extractFrame({
    ...limits,
    operation: "extract-frame",
    inputPath,
    timeSeconds,
    outputPath,
  });
  if (response.timedOut || response.exitCode !== 0)
    throw new Error(`Kinocut frame extraction failed at ${timeSeconds}s.`);
  return decodePng(await readFile(outputPath));
}

async function digest(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return `sha256:${hash.digest("hex")}`;
}

async function newOutputDirectory<T>(destination: string, build: (stage: string) => Promise<T>) {
  const output = resolve(destination);
  try {
    await access(output);
    throw new Error(`Output already exists: ${output}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(dirname(output), { recursive: true });
  const stage = await mkdtemp(join(dirname(output), `.${basename(output)}-`));
  try {
    const result = await build(stage);
    await rename(stage, output);
    return result;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function rebuildReference(
  sourcePath: string,
  destination: string,
  transport = createStdioKinocutTransport(),
) {
  const source = await realpath(sourcePath);
  const timing = await referenceInfo(transport, source);
  const sourceRef = await digest(source);
  const cuts = await transport.detectScenes(source, timing.denominator / timing.numerator);
  const { fps, durationInFrames, shots } = referenceShotList(timing, cuts);
  const composition = { width: timing.width, height: timing.height, fps, durationInFrames };
  return newOutputDirectory(destination, async (stage) => {
    const evidenceDir = join(stage, "reference-frames");
    await mkdir(evidenceDir);
    const runtime = await createMcpServerRuntime({
      dataDir: stage,
      projectComposition: composition,
    });
    try {
      const projectId = runtime.projectId;
      let head = runtime.facade.readSessionHead({ projectId, headRevisionId: "" }) ?? "";
      const saved = [];
      for (const [order, shot] of shots.entries()) {
        const frameFile = `shot-${order + 1}.png`;
        const durationFrames = shot.endFrame - shot.startFrame;
        const samples = [];
        for (const sourceFrame of new Set([
          shot.sourceStart,
          shot.referenceFrame,
          shot.sourceEnd - 1,
        ])) {
          const file =
            sourceFrame === shot.referenceFrame
              ? frameFile
              : `shot-${order + 1}-f${sourceFrame}.png`;
          const seconds = (sourceFrame * timing.denominator) / timing.numerator;
          const image = await extractFrame(transport, source, seconds, join(evidenceDir, file));
          if (image.width !== timing.width || image.height !== timing.height) {
            throw new Error("Extracted frame dimensions differ from probe.");
          }
          samples.push({
            sourceFrame,
            file,
            frame: Math.round(seconds * fps) - shot.startFrame,
            scene: draftReferenceScene(image, fps, durationFrames),
          });
        }
        const middle = samples.find((sample) => sample.sourceFrame === shot.referenceFrame)!;
        const scene = fitReferenceMotion(middle.scene, samples);
        const created = await runtime.facade.createShot(
          { projectId, headRevisionId: head },
          { order, durationFrames },
        );
        const changed = await runtime.facade.updateShot(
          { projectId, headRevisionId: created.headRevisionId },
          {
            shotId: created.shot.id,
            patch: {
              capability: [{ capabilityId: "motion.scene", version: "1", params: { ...scene } }],
            },
          },
        );
        head = changed.headRevisionId;
        saved.push({
          ...shot,
          shotId: created.shot.id,
          editableLayerCount: scene.compositions.main!.layers.length,
          movingLayerIds: scene.compositions
            .main!.layers.filter((layer) => layer.transform.position?.kind === "keyframes")
            .map((layer) => layer.layerId),
          referencePng: `reference-frames/${frameFile}`,
          samples: samples.map(({ sourceFrame, frame, file }) => ({
            sourceFrame,
            projectFrame: shot.startFrame + frame,
            png: `reference-frames/${file}`,
          })),
        });
      }
      if ((await digest(source)) !== sourceRef)
        throw new Error("Reference changed during analysis.");
      const report = {
        version: 1,
        sourceRef,
        timing,
        composition,
        projectId,
        revisionId: head,
        shots: saved,
      };
      await writeFile(join(stage, "reference.json"), JSON.stringify(report, null, 2) + "\n");
      return report;
    } finally {
      await runtime.close();
    }
  });
}

export async function compareReference(
  projectDirectory: string,
  renderedPath: string,
  destination: string,
) {
  const project = await realpath(projectDirectory);
  const rendered = await realpath(renderedPath);
  const transport = createStdioKinocutTransport();
  const report = JSON.parse(await readFile(join(project, "reference.json"), "utf8")) as Awaited<
    ReturnType<typeof rebuildReference>
  >;
  const timing = await referenceInfo(transport, rendered);
  if (
    report.version !== 1 ||
    !Array.isArray(report.shots) ||
    report.shots.length > 128 ||
    !report.shots.length ||
    timing.width !== report.composition.width ||
    timing.height !== report.composition.height ||
    timing.frameCount !== report.composition.durationInFrames ||
    timing.numerator !== timing.denominator * report.composition.fps
  ) {
    throw new Error("Rendered video dimensions, rate or length differs from the reference draft.");
  }
  return newOutputDirectory(destination, async (stage) => {
    const comparison = [];
    for (const [i, shot] of report.shots.entries()) {
      if (
        !Number.isSafeInteger(shot.reviewFrame) ||
        shot.reviewFrame < 0 ||
        shot.reviewFrame >= timing.frameCount
      ) {
        throw new Error("Invalid review frame.");
      }
      const name = `shot-${i + 1}.png`;
      const source = decodePng(await readFile(join(project, "reference-frames", name)));
      const candidate = await extractFrame(
        transport,
        rendered,
        shot.reviewFrame / report.composition.fps,
        join(stage, name),
      );
      comparison.push({
        shotId: shot.shotId,
        referenceFrame: shot.referenceFrame,
        reviewFrame: shot.reviewFrame,
        rgbMeanAbsoluteError: frameDifference(source, candidate),
        candidatePng: name,
      });
    }
    await writeFile(join(stage, "comparison.json"), JSON.stringify(comparison, null, 2) + "\n");
    return comparison;
  });
}
