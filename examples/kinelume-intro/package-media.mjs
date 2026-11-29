#!/usr/bin/env node
/** Derive distributable assets from verified Kinelume frames and the original score. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const output = join(root, "output");
const release = join(output, "release");
const ffmpeg = process.env.FFMPEG_BIN ?? "ffmpeg";
const ffprobe = process.env.FFPROBE_BIN ?? "ffprobe";
const hash = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

async function run(binary, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { shell: false, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0
        ? resolve({ stdout, stderr })
        : reject(new Error(`${binary} exited ${code}: ${stderr.slice(-6000)}`)),
    );
  });
}

await mkdir(release, { recursive: true });
const filmManifest = JSON.parse(
  await readFile(join(output, "kinelume-intro.manifest.json"), "utf8"),
);
const heroManifest = JSON.parse(
  await readFile(join(output, "kinelume-hero.manifest.json"), "utf8"),
);
const film = filmManifest.artifacts.find((artifact) => artifact.path === "kinelume-intro.mp4");
const hero = heroManifest.artifacts.find((artifact) => artifact.path === "kinelume-hero.mp4");
for (const [asset, expectedFrames, audioCodec] of [
  [film, 3600, "aac"],
  [hero, 450, null],
]) {
  assert.equal(asset?.decodeVerified, true, "A fully decoded native film is required");
  assert.equal(asset.frameCount, expectedFrames);
  assert.equal(asset.width, 1920);
  assert.equal(asset.height, 1080);
  assert.equal(asset.fps, 30);
  assert.equal(asset.audioCodec, audioCodec);
  assert.equal(asset.sha256, hash(await readFile(join(output, asset.path))));
}
assert.equal(
  filmManifest.sourceRevision,
  heroManifest.sourceRevision,
  "Film and hero must come from the same source revision",
);
assert.equal(
  filmManifest.renderIdentity,
  heroManifest.renderIdentity,
  "Film and hero must share their scene inputs",
);

const sourceCopies = [
  [join(output, "kinelume-intro.mp4"), "kinelume-intro.mp4"],
  [join(output, "kinelume-hero.mp4"), "kinelume-hero.mp4"],
  [join(output, "kinelume-intro.srt"), "kinelume-intro.srt"],
  [join(output, "kinelume-intro.vtt"), "kinelume-intro.vtt"],
  [join(output, "kinelume-player.html"), "kinelume-player.html"],
  [join(output, "storyboard-contact-sheet.png"), "storyboard-contact-sheet.png"],
  [join(output, "kinelume-intro.manifest.json"), "kinelume-intro.manifest.json"],
  [join(output, "kinelume-hero.manifest.json"), "kinelume-hero.manifest.json"],
  [join(output, "kinelume-player.manifest.json"), "kinelume-player.manifest.json"],
  [join(output, "score.manifest.json"), "score.manifest.json"],
  [join(root, "proof/evidence.json"), "edit-evidence.json"],
  [join(root, "proof/workbench-captures.json"), "workbench-captures.json"],
  [join(root, "proof/workbench.png"), "workbench.png"],
  [join(root, "project.json"), "project.json"],
];
for (const [source, target] of sourceCopies) await copyFile(source, join(release, target));

await run(ffmpeg, [
  "-v",
  "error",
  "-y",
  "-i",
  join(output, "kinelume-hero.mp4"),
  "-t",
  "6",
  "-filter_complex",
  "fps=12,scale=960:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a",
  "-loop",
  "0",
  join(release, "kinelume-readme.gif"),
]);
const posters = [
  ["kinelume-poster.jpg", "variant-poster-wide", 1920, 1080],
  ["edit-before.jpg", "variant-edit-before-wide", 1920, 1080],
  ["edit-after.jpg", "variant-edit-after-wide", 1920, 1080],
  ["format-wide.jpg", "variant-poster-wide", 1920, 1080],
  ["format-portrait.jpg", "variant-poster-portrait", 1080, 1920],
  ["style-slate.jpg", "variant-slate-wide", 1920, 1080],
  ["style-lime.jpg", "variant-lime-wide", 1920, 1080],
];
for (const [file, source] of posters) {
  await run(ffmpeg, [
    "-v",
    "error",
    "-y",
    "-i",
    join(output, `${source}-stills/frame-000120.png`),
    "-frames:v",
    "1",
    "-q:v",
    "2",
    "-update",
    "1",
    join(release, file),
  ]);
}
await run(ffmpeg, [
  "-v",
  "error",
  "-y",
  "-i",
  join(output, "score.wav"),
  "-c:a",
  "aac",
  "-b:a",
  "192k",
  "-movflags",
  "+faststart",
  join(release, "kinelume-score.m4a"),
]);

const derivatives = {};
for (const file of [
  "kinelume-readme.gif",
  ...posters.map(([file]) => file),
  "kinelume-score.m4a",
]) {
  const path = join(release, file);
  const decode = await run(ffmpeg, ["-v", "error", "-xerror", "-i", path, "-f", "null", "-"]);
  assert.equal(decode.stderr.trim(), "", `${file} must decode without errors`);
  const probe = await run(ffprobe, [
    "-v",
    "error",
    "-count_frames",
    "-show_streams",
    "-show_format",
    "-of",
    "json",
    path,
  ]);
  derivatives[file] = JSON.parse(probe.stdout);
}
const gifVideo = derivatives["kinelume-readme.gif"].streams.find(
  (stream) => stream.codec_type === "video",
);
assert.equal(Number(gifVideo.nb_read_frames), 72);
assert.equal(gifVideo.width, 960);
assert.equal(gifVideo.height, 540);
for (const [file, , width, height] of posters) {
  const poster = derivatives[file].streams[0];
  assert.equal(poster.width, width, `${file} width`);
  assert.equal(poster.height, height, `${file} height`);
}
const score = derivatives["kinelume-score.m4a"].streams[0];
assert.equal(score.codec_name, "aac");
assert.equal(score.channels, 2);
assert.equal(Number(score.sample_rate), 48_000);
assert(Math.abs(Number(score.duration) - 120) < 0.08);

const artifacts = [];
for (const file of (await readdir(release)).sort()) {
  if (file === "release-manifest.json") continue;
  const bytes = await readFile(join(release, file));
  artifacts.push({ file, bytes: bytes.length, sha256: hash(bytes) });
}
await writeFile(
  join(release, "release-manifest.json"),
  JSON.stringify(
    {
      schema: "kinelume-intro-release/v1",
      sourceRevision: filmManifest.sourceRevision,
      renderIdentity: filmManifest.renderIdentity,
      createdAt: new Date().toISOString(),
      source: "https://github.com/Beritwu/kinelume/tree/main/examples/kinelume-intro",
      production: {
        filmFrames: 3600,
        heroFrames: 450,
        width: 1920,
        height: 1080,
        fps: 30,
        nativeRenderer: "native-chrome-cdp",
      },
      derivedAssets: {
        readme: "The first 6 seconds of the verified hero, sampled at 12 fps",
        poster: "The native poster variant at project frame 120",
        comparisons: posters.slice(1).map(([file, source, width, height]) => ({
          file,
          source: `${source}-stills/frame-000120.png`,
          width,
          height,
        })),
        score: "AAC encoding of the original 120-second PCM master",
      },
      mediaDecodeVerified: true,
      visualReview: "Required separately; technical media checks do not approve the design",
      artifacts,
    },
    null,
    2,
  ) + "\n",
);
console.log(`Packaged ${artifacts.length} verified source and media artifacts in ${release}`);
