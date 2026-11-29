#!/usr/bin/env node
/**
 * Kinelume's own introduction, rendered by the production native adapter.
 * There is no parallel drawing implementation: Scene.tsx is the source for
 * captured PNGs, MP4, stills and the browser host document.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const exampleRoot = dirname(scriptPath);
const repoRoot = resolve(exampleRoot, "../..");
const loaderPath = join(repoRoot, "e2e/repair-path/register-ts-loader.mjs");
const args = parseArgs(process.argv.slice(2));

if (args.help) {
  console.log(`Kinelume introduction — production native Chrome/CDP renderer

  node examples/kinelume-intro/render.mjs [options]

  (no options)              Render all project frames as kinelume-intro.mp4
  --still=150              Render one native PNG
  --frames=90,450,900       Render sparse PNGs and a contact sheet
  --range=0:600            Render [start, end) global frames, without retiming
  --name=opening-proof     Output basename (default: kinelume-intro)
  --bundle                 Export the same scene as a self-contained HTML host
  --variant=default        Scene input prop; accepted variants belong to Scene.tsx
  --props=props.json       Extra scene input props, merged after project/variant
  --aspect=9:16            Portrait config; Scene.tsx controls the layout
  --width=1280 --height=720 Override both dimensions
  --audio=master.wav       Mux a full-project audio master, trimmed to --range
  --chunk=180              Frames per independently verified MP4 chunk
  --concurrency=2          Native renderer worker tabs
  --keep-frames            Keep lossless PNG sequences after encoding
  --no-resume              Render again instead of reusing matching verified chunks
  --project=project.json   Project JSON, relative to the current working directory
  --out=directory          Output directory (default: this example's output/)
  --chrome=/path/to/chrome Chrome executable (or set MOTION_CHROME_BIN)

Requires the repository's installed dependencies, Node 22–24, Chrome, FFmpeg
and FFprobe. The script registers the repository's TypeScript source loader.
See examples/kinelume-intro/RENDERING.md for production and verification details.`);
} else if (
  !process.execArgv.includes("--experimental-transform-types") ||
  !process.execArgv.includes(loaderPath)
) {
  const child = spawn(
    process.execPath,
    [
      "--experimental-transform-types",
      "--import",
      loaderPath,
      scriptPath,
      ...process.argv.slice(2),
    ],
    { stdio: "inherit", shell: false },
  );
  child.once("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.once("exit", (code) => {
    process.exitCode = code ?? 1;
  });
} else {
  await main().catch((error) => {
    console.error(`Kinelume render failed: ${error.stack ?? error.message ?? error}`);
    process.exitCode = 1;
  });
}

function parseArgs(argv) {
  const result = {};
  const switches = new Set(["help", "bundle", "keep-frames", "no-resume"]);
  const values = new Set([
    "still",
    "frames",
    "range",
    "name",
    "variant",
    "props",
    "aspect",
    "width",
    "height",
    "audio",
    "chunk",
    "concurrency",
    "project",
    "out",
    "chrome",
  ]);
  for (let i = 0; i < argv.length; i++) {
    const match = /^--([^=]+)(?:=(.*))?$/.exec(argv[i]);
    if (!match) throw new Error(`Expected an option, got ${argv[i]}`);
    const [, key, inline] = match;
    if (switches.has(key)) {
      if (inline !== undefined) throw new Error(`--${key} does not take a value`);
      result[key] = true;
    } else if (values.has(key)) {
      const value = inline ?? argv[++i];
      if (value === undefined || value.startsWith("--")) throw new Error(`--${key} needs a value`);
      result[key] = value;
    } else {
      throw new Error(`Unknown option --${key}; see --help`);
    }
  }
  return result;
}

function integer(value, label, minimum = 1) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new Error(`${label} must be an integer >= ${minimum}`);
  }
  return parsed;
}

function sha256(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

async function fileFact(path, base = repoRoot) {
  const bytes = await readFile(path);
  return {
    path: relative(base, path).split("\\").join("/"),
    bytes: bytes.length,
    sha256: sha256(bytes),
  };
}

async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function run(command, argv, timeoutMs = 300_000) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, argv, {
      cwd: repoRoot,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    timer.unref();
    child.stdout.on("data", (bytes) => {
      if (stdout.length < 16_000_000) stdout += bytes;
    });
    child.stderr.on("data", (bytes) => {
      if (stderr.length < 16_000_000) stderr += bytes;
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || timedOut) {
        reject(
          new Error(
            `${command} ${timedOut ? "timed out" : `exited ${code}`}\n${stderr.slice(-6000)}`,
          ),
        );
      } else resolveRun({ stdout, stderr });
    });
  });
}

function parseRange(config) {
  const range = args.range === undefined ? [0, config.durationInFrames] : args.range.split(":");
  if (range.length !== 2) throw new Error("--range must be start:end (end exclusive)");
  const start = integer(range[0], "range start", 0);
  const end = integer(range[1], "range end", 1);
  if (start >= end || end > config.durationInFrames)
    throw new Error("--range is outside the project");
  return { start, end };
}

async function verifyVideo(path, expected, ffmpeg, ffprobe, audioRequired) {
  const decode = await run(
    ffmpeg,
    ["-v", "error", "-xerror", "-i", path, "-f", "null", "-"],
    600_000,
  );
  if (decode.stderr.trim()) throw new Error(`Full-stream decode emitted errors: ${decode.stderr}`);
  const probe = await run(
    ffprobe,
    ["-v", "error", "-count_frames", "-show_format", "-show_streams", "-of", "json", path],
    600_000,
  );
  const data = JSON.parse(probe.stdout);
  const video = data.streams.find((stream) => stream.codec_type === "video");
  const audio = data.streams.find((stream) => stream.codec_type === "audio");
  const frameCount = Number(video?.nb_read_frames);
  const durationSec = Number(video?.duration ?? data.format?.duration);
  const [fpsNumerator, fpsDenominator] = String(video?.avg_frame_rate).split("/").map(Number);
  const fps = fpsNumerator / fpsDenominator;
  if (video?.width !== expected.width || video?.height !== expected.height) {
    throw new Error(`Unexpected dimensions: ${video?.width} × ${video?.height}`);
  }
  if (video?.codec_name !== "h264" || video?.pix_fmt !== "yuv420p") {
    throw new Error("Expected H.264 / yuv420p output");
  }
  if (frameCount !== expected.frameCount)
    throw new Error(`Expected ${expected.frameCount} frames; decoded ${frameCount}`);
  if (Math.abs(fps - expected.fps) > 0.0001)
    throw new Error(`Expected ${expected.fps} fps; found ${fps}`);
  if (Math.abs(durationSec - frameCount / expected.fps) > Math.max(0.08, 1.5 / expected.fps)) {
    throw new Error(`Unexpected video duration ${durationSec}`);
  }
  if (audioRequired && audio?.codec_name !== "aac")
    throw new Error("Expected the requested AAC audio track");
  return {
    width: video.width,
    height: video.height,
    fps,
    frameCount,
    durationSec,
    videoCodec: video.codec_name,
    pixelFormat: video.pix_fmt,
    audioCodec: audio?.codec_name ?? null,
    decodeVerified: true,
  };
}

function subtitleTime(frame, fps, separator) {
  const totalMs = Math.round((frame / fps) * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor(totalMs / 60_000) % 60;
  const seconds = Math.floor(totalMs / 1000) % 60;
  const milliseconds = totalMs % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}${separator}${String(milliseconds).padStart(3, "0")}`;
}

async function exportSubtitles(project, range, config, outputRoot, name) {
  const cues = (project.subtitles ?? [])
    .map((cue) => ({
      start: Math.round(cue.startFrame ?? cue.startSec * config.fps),
      end: Math.round(cue.endFrame ?? cue.endSec * config.fps),
      text: String(cue.text ?? ""),
    }))
    .filter((cue) => cue.end > range.start && cue.start < range.end && cue.text.length > 0)
    .map((cue) => ({
      ...cue,
      start: Math.max(cue.start, range.start) - range.start,
      end: Math.min(cue.end, range.end) - range.start,
    }));
  if (
    cues.some(
      (cue) => !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end <= cue.start,
    )
  ) {
    throw new Error("Subtitles must have finite start/end frames or seconds, with end > start");
  }
  if (!cues.length) return [];
  const artifacts = [];
  for (const format of ["srt", "vtt"]) {
    const separator = format === "srt" ? "," : ".";
    const content = cues
      .map(
        (cue, index) =>
          `${index + 1}\n${subtitleTime(cue.start, config.fps, separator)} --> ${subtitleTime(cue.end, config.fps, separator)}\n${cue.text}\n`,
      )
      .join("\n");
    const path = join(outputRoot, `${name}.${format}`);
    await writeFile(path, `${format === "vtt" ? "WEBVTT\n\n" : ""}${content}\n`);
    artifacts.push(await fileFact(path, outputRoot));
  }
  return artifacts;
}

async function main() {
  const projectPath = args.project ? resolve(args.project) : join(exampleRoot, "project.json");
  const scenePath = join(exampleRoot, "Scene.tsx");
  const project = JSON.parse(await readFile(projectPath, "utf8"));
  const base = project.config ?? project;
  const config = {
    width: integer(base.width ?? 1920, "width"),
    height: integer(base.height ?? 1080, "height"),
    fps: Number(base.fps ?? 30),
    durationInFrames: integer(base.durationInFrames ?? 3600, "durationInFrames"),
  };
  if (args.aspect) {
    if (args.aspect === "9:16") Object.assign(config, { width: 1080, height: 1920 });
    else if (args.aspect === "16:9") Object.assign(config, { width: 1920, height: 1080 });
    else throw new Error("--aspect supports 16:9 or 9:16; use --width/--height for other formats");
  }
  if (args.width || args.height) {
    if (!args.width || !args.height) throw new Error("Specify --width and --height together");
    config.width = integer(args.width, "width");
    config.height = integer(args.height, "height");
  }
  if (config.width % 2 || config.height % 2)
    throw new Error("H.264 yuv420p output dimensions must be even");
  if (!Number.isFinite(config.fps) || config.fps <= 0) throw new Error("fps must be positive");
  const range = parseRange(config);
  const name = args.name ?? "kinelume-intro";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name))
    throw new Error("--name must be a plain filename basename");
  const outputRoot = args.out ? resolve(args.out) : join(exampleRoot, "output");
  const seed = project.seed ?? 8101;
  const workbenchPath = join(exampleRoot, "proof/workbench.png");
  let workbenchDataUrl = null;
  try {
    workbenchDataUrl = `data:image/png;base64,${(await readFile(workbenchPath)).toString("base64")}`;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const inputProps = {
    project,
    variant: args.variant ?? "default",
    workbenchDataUrl,
    ...(args.props ? JSON.parse(await readFile(resolve(args.props), "utf8")) : {}),
  };
  const concurrency = integer(args.concurrency ?? 2, "concurrency");
  const chunkSize = integer(args.chunk ?? 180, "chunk");
  const chromeBinary = args.chrome ?? process.env.MOTION_CHROME_BIN ?? process.env.CHROME_BIN;
  if (!chromeBinary)
    throw new Error("Set MOTION_CHROME_BIN or --chrome to a working Chrome executable");
  await mkdir(outputRoot, { recursive: true });
  const [
    { createNativeRendererAdapter },
    { createNativeCdpRenderEngine, nativeFrameFileName },
    { bundleNativeHostDocument },
    videoExport,
  ] = await Promise.all([
    import(pathToFileURL(join(repoRoot, "packages/renderer-native/src/native-adapter.ts"))),
    import(pathToFileURL(join(repoRoot, "packages/renderer-native/src/native-engine.ts"))),
    import(pathToFileURL(join(repoRoot, "packages/renderer-native/src/bundler.ts"))),
    import(pathToFileURL(join(repoRoot, "apps/render-api/src/video-export.ts"))),
  ]);
  const ffmpeg = videoExport.resolveFfmpegBinary();
  const ffprobe = videoExport.resolveFfprobeBinary();
  if (!ffmpeg || !ffprobe)
    throw new Error("Install FFmpeg and FFprobe or set FFMPEG_BIN / FFPROBE_BIN");
  const [chromeVersion, ffmpegVersion, ffprobeVersion, gitHead, bundle] = await Promise.all([
    run(chromeBinary, ["--version"]),
    run(ffmpeg, ["-version"]),
    run(ffprobe, ["-version"]),
    run("git", ["rev-parse", "HEAD"]).catch(() => ({ stdout: "unavailable" })),
    bundleNativeHostDocument({
      entryPoint: scenePath,
      config,
      seed,
      inputProps,
      initialFrame: range.start,
    }),
  ]);
  const sourcePaths = new Set([
    scenePath,
    projectPath,
    scriptPath,
    join(repoRoot, "pnpm-lock.yaml"),
  ]);
  if (workbenchDataUrl !== null) sourcePaths.add(workbenchPath);
  for (const modulePath of bundle.inputModules) {
    const path = isAbsolute(modulePath) ? modulePath : resolve(repoRoot, modulePath);
    try {
      await access(path);
      sourcePaths.add(path);
    } catch {
      /* esbuild's virtual host has no file */
    }
  }
  const sources = await Promise.all([...sourcePaths].sort().map((path) => fileFact(path)));
  const versions = {
    node: process.version,
    chrome: chromeVersion.stdout.trim(),
    ffmpeg: ffmpegVersion.stdout.split("\n")[0],
    ffprobe: ffprobeVersion.stdout.split("\n")[0],
  };
  const identity = sha256(JSON.stringify({ config, seed, inputProps, sources, versions }));
  const manifest = {
    schema: "kinelume-intro-render/v1",
    title: project.title ?? project.name ?? "Kinelume",
    createdAt: new Date().toISOString(),
    renderer: "native-chrome-cdp",
    rendererVersion: "1.0.0",
    config,
    seed,
    variant: inputProps.variant,
    range,
    renderIdentity: identity,
    sourceRevision: gitHead.stdout.trim(),
    sources,
    toolVersions: versions,
    command: ["node", relative(repoRoot, scriptPath), ...process.argv.slice(2)],
    artifacts: [],
  };

  if (args.bundle) {
    const htmlPath = join(outputRoot, `${name}.html`);
    await writeFile(htmlPath, bundle.html);
    manifest.artifacts.push(await fileFact(htmlPath, outputRoot));
    manifest.hostApi = {
      seek: "window.__VM_SEEK_FRAME__(frame, seed?)",
      readiness: "window.__VM_READINESS__()",
    };
    await writeJson(join(outputRoot, `${name}.manifest.json`), manifest);
    console.log(`Bundled the native Scene.tsx host: ${htmlPath}`);
    return;
  }

  const engine = createNativeCdpRenderEngine({ chromeBinary, concurrency, timeoutMs: 600_000 });
  const workRoot = join(outputRoot, ".work", identity.slice(7, 23));
  await mkdir(workRoot, { recursive: true });
  const document = {
    kind: "native-composition",
    ref: identity,
    entryPoint: scenePath,
    inputProps,
  };
  const adapter = createNativeRendererAdapter({
    outputRoot: workRoot,
    engine,
    document,
    concurrency,
  });
  try {
    if (args.still !== undefined || args.frames !== undefined) {
      if (args.still !== undefined && args.frames !== undefined)
        throw new Error("Choose --still or --frames");
      const frames = [
        ...new Set(
          (args.frames ?? args.still).split(",").map((value) => integer(value, "frame", 0)),
        ),
      ];
      if (frames.some((frame) => frame >= config.durationInFrames))
        throw new Error("Frame is outside the project");
      const stillRoot = join(outputRoot, `${name}-stills`);
      await mkdir(stillRoot, { recursive: true });
      const captures = await engine.captureFrames({
        document,
        frames,
        options: { config, seed, outputDir: stillRoot, concurrency },
      });
      for (const capture of captures.frames) {
        manifest.artifacts.push({
          ...(await fileFact(join(stillRoot, nativeFrameFileName(capture.frame)), outputRoot)),
          frame: capture.frame,
          nativeContentHash: capture.contentHash,
        });
      }
      if (frames.length > 1) {
        const tilesRoot = join(workRoot, "contact-sheet");
        await mkdir(tilesRoot, { recursive: true });
        for (const [index, frame] of frames.entries()) {
          await copyFile(
            join(stillRoot, nativeFrameFileName(frame)),
            join(tilesRoot, `tile-${String(index).padStart(4, "0")}.png`),
          );
        }
        const columns = Math.min(3, frames.length);
        const rows = Math.ceil(frames.length / columns);
        const sheetPath = join(outputRoot, `${name}-contact-sheet.png`);
        await run(ffmpeg, [
          "-v",
          "error",
          "-y",
          "-framerate",
          "1",
          "-i",
          join(tilesRoot, "tile-%04d.png"),
          "-vf",
          `scale=640:-2,tile=${columns}x${rows}:nb_frames=${frames.length}:margin=12:padding=12:color=0x090b10`,
          "-frames:v",
          "1",
          "-update",
          "1",
          sheetPath,
        ]);
        manifest.artifacts.push(await fileFact(sheetPath, outputRoot));
      }
      manifest.sampledFrames = frames;
      await writeJson(join(outputRoot, `${name}.manifest.json`), manifest);
      console.log(`Captured ${frames.length} actual native frames in ${stillRoot}`);
      return;
    }

    const chunksRoot = join(workRoot, "chunks");
    await mkdir(chunksRoot, { recursive: true });
    const chunks = [];
    const renderStarted = Date.now();
    for (let start = range.start; start < range.end; start += chunkSize) {
      const end = Math.min(start + chunkSize, range.end);
      const chunkName = `${String(start).padStart(6, "0")}-${String(end).padStart(6, "0")}`;
      const chunkPath = join(chunksRoot, `${chunkName}.mp4`);
      const receiptPath = join(chunksRoot, `${chunkName}.json`);
      let receipt;
      if (!args["no-resume"]) {
        try {
          const previous = JSON.parse(await readFile(receiptPath, "utf8"));
          if (
            previous.renderIdentity === identity &&
            previous.sha256 === sha256(await readFile(chunkPath)) &&
            previous.decodeVerified === true
          ) {
            receipt = previous;
            console.log(`Reuse verified frames ${start}–${end - 1}`);
          }
        } catch {
          /* no complete matching chunk: render it below */
        }
      }
      if (!receipt) {
        console.log(
          `Native render ${start}–${end - 1} / ${range.end - 1} (${config.width} × ${config.height})`,
        );
        const rendered = await adapter.renderRange(start, end, { config, seed });
        if (
          rendered.frames.length !== end - start ||
          rendered.frames.some((frame, index) => frame.frame !== start + index)
        ) {
          throw new Error(`Native adapter did not return the exact ordered range ${start}:${end}`);
        }
        const frameDir = join(workRoot, `frames-${start}-${end}`);
        const tempDir = join(chunksRoot, chunkName);
        await mkdir(tempDir, { recursive: true });
        const encoded = await videoExport.encodeAndVerifyMp4({
          frameDir,
          fps: config.fps,
          width: config.width,
          height: config.height,
          expectedFrameCount: end - start,
          tempDir,
          startNumber: start,
          ffmpegBinary: ffmpeg,
          ffprobeBinary: ffprobe,
          timeoutMs: 600_000,
        });
        await rename(encoded.mp4Path, chunkPath);
        receipt = {
          renderIdentity: identity,
          start,
          end,
          ...encoded,
          mp4Path: relative(outputRoot, chunkPath),
          frames: rendered.frames.map((frame) => ({
            frame: frame.frame,
            contentHash: frame.contentHash,
          })),
        };
        await writeJson(receiptPath, receipt);
        if (!args["keep-frames"]) await rm(frameDir, { recursive: true });
        await rm(tempDir, { recursive: true });
      }
      chunks.push({ path: chunkPath, receipt });
    }
    // Copying already encoded native frame chunks is lossless; FFmpeg creates no scene imagery.
    const concatList = join(workRoot, `${name}-concat.txt`);
    await writeFile(
      concatList,
      chunks.map(({ path }) => `file '${path.replaceAll("'", "'\\''")}'`).join("\n") + "\n",
    );
    const tempPath = join(outputRoot, `${name}.tmp.mp4`);
    const muxArgs = ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", concatList];
    if (args.audio) {
      const audioPath = resolve(args.audio);
      const audioDuration = (range.end - range.start) / config.fps;
      muxArgs.push(
        "-ss",
        String(range.start / config.fps),
        "-i",
        audioPath,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-af",
        `apad,atrim=duration=${audioDuration}`,
        "-t",
        String(audioDuration),
      );
      manifest.audioMaster = await fileFact(audioPath);
    } else muxArgs.push("-map", "0:v:0", "-c:v", "copy");
    muxArgs.push("-movflags", "+faststart", tempPath);
    await run(ffmpeg, muxArgs, 600_000);
    const verification = await verifyVideo(
      tempPath,
      { ...config, frameCount: range.end - range.start },
      ffmpeg,
      ffprobe,
      Boolean(args.audio),
    );
    const finalPath = join(outputRoot, `${name}.mp4`);
    await rename(tempPath, finalPath);
    manifest.artifacts.push({ ...(await fileFact(finalPath, outputRoot)), ...verification });
    manifest.artifacts.push(...(await exportSubtitles(project, range, config, outputRoot, name)));
    manifest.chunks = chunks.map(({ receipt }) => receipt);
    manifest.productionElapsedSec = Number(((Date.now() - renderStarted) / 1000).toFixed(3));
    await writeJson(join(outputRoot, `${name}.manifest.json`), manifest);
    console.log(
      `Verified ${verification.frameCount} frames, ${verification.durationSec}s: ${finalPath}`,
    );
  } finally {
    await engine.dispose();
  }
}
