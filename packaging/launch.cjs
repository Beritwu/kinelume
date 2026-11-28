"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { register } = require("node:module");
const { pathToFileURL } = require("node:url");

const bundle = path.resolve(__dirname, "..");
const local = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
  "VideoMaster",
);
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const metadata = readJson(path.join(bundle, "runtime.json"));

function inside(root, relative) {
  if (
    typeof relative !== "string" ||
    !relative ||
    relative.includes("\\") ||
    relative.includes(":") ||
    relative.split("/").some((x) => !x || x === "." || x === "..")
  ) {
    throw new Error("Invalid path in Video Master bundle metadata.");
  }
  return path.join(root, ...relative.split("/"));
}

async function prepare() {
  if (!/^[a-f0-9]{64}$/.test(metadata.app_sha256)) throw new Error("Invalid runtime digest.");
  const location = crypto.createHash("sha256").update(bundle).digest("hex").slice(0, 12);
  const key = metadata.app_sha256.slice(0, 20) + "-" + location;
  const cache = path.join(local, "runtime");
  fs.mkdirSync(cache, { recursive: true });
  const pointer = path.join(cache, key + ".json");

  function current() {
    if (!fs.existsSync(pointer)) return undefined;
    const name = readJson(pointer);
    if (typeof name !== "string" || path.basename(name) !== name || !name.startsWith(key + "-")) {
      throw new Error("Invalid runtime cache marker.");
    }
    const ready = path.join(cache, name);
    if (!fs.existsSync(path.join(ready, "apps", "mcp-server", "src", "main.ts"))) {
      throw new Error("Incomplete runtime cache. Remove " + pointer + " and prepare again.");
    }
    return ready;
  }

  const previous = current();
  if (previous) return previous;
  const workspace = fs.mkdtempSync(path.join(cache, key + "-"));
  try {
    const payload = path.join(bundle, "app.zip");
    const hash = crypto.createHash("sha256");
    for await (const block of fs.createReadStream(payload)) hash.update(block);
    if (hash.digest("hex") !== metadata.app_sha256)
      throw new Error("The packaged application failed its checksum.");
    const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    const extract = spawnSync(tar, ["-xf", payload, "-C", workspace], {
      windowsHide: true,
      stdio: ["ignore", "ignore", "inherit"],
    });
    if (extract.error) throw extract.error;
    if (extract.status !== 0) throw new Error("Could not extract the Video Master runtime.");
    for (const [entry, target, kind] of readJson(path.join(workspace, "bundle-links.json"))) {
      const link = inside(workspace, entry);
      const physical = inside(workspace, target);
      fs.mkdirSync(path.dirname(link), { recursive: true });
      if (kind === "dir") fs.symlinkSync(physical, link, "junction");
      else if (kind === "file") fs.linkSync(physical, link);
      else throw new Error("Invalid package link type.");
    }

    // Publish a complete workspace. Parallel clients can unpack independently; only one wins.
    const ready = path.join(workspace, ".runtime-ready.json");
    fs.writeFileSync(ready, JSON.stringify(path.basename(workspace)));
    try {
      fs.linkSync(ready, pointer);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const winner = current();
      if (!winner) throw error;
      fs.rmSync(workspace, { recursive: true, force: true });
      return winner;
    }
    return workspace;
  } catch (error) {
    fs.rmSync(workspace, { recursive: true, force: true });
    throw error;
  }
}

async function main() {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("Windows x64 is required.");
  const mediaRoot = path.join(bundle, "media");
  const layout = readJson(path.join(mediaRoot, "layout.json"));
  const media = {};
  for (const name of ["kinocut", "ffmpeg", "ffprobe", "puppeteerCache", "canvasChrome"]) {
    media[name] = inside(mediaRoot, layout[name]);
    if (!fs.existsSync(media[name])) throw new Error("Missing bundled media component: " + name);
  }
  const workspace = await prepare();
  const args = process.argv.slice(2);
  if (args[0] === "--prepare") {
    process.stderr.write("Video Master runtime ready at " + workspace + "\n");
    return;
  }
  process.env.MOTION_MCP_DATA_DIR = path.resolve(
    process.env.MOTION_MCP_DATA_DIR || path.join(local, "data"),
  );
  process.env.KINOCUT_BIN = media.kinocut;
  process.env.KINOCUT_FFMPEG_EXECUTABLE = media.ffmpeg;
  process.env.KINOCUT_FFPROBE_EXECUTABLE = media.ffprobe;
  process.env.PUPPETEER_CACHE_DIR = media.puppeteerCache;
  process.env.CHROME_PATH = media.canvasChrome;
  process.env.CHROME_BIN = media.canvasChrome;
  process.env.MOTION_CHROME_BIN = media.canvasChrome;
  process.env.MOTION_CHROME_EXECUTABLE_PATH = media.canvasChrome;
  process.env.PATH = [
    path.dirname(media.ffmpeg),
    path.dirname(media.ffprobe),
    process.env.PATH || "",
  ].join(path.delimiter);
  const entries = {
    reference: "apps/mcp-server/src/skills/reference-cli.ts",
    generate: "apps/mcp-server/src/generation/cli.ts",
    cost: "packages/core/src/cost/cli/main.ts",
  };
  const mode = args[0];
  if (mode && !Object.hasOwn(entries, mode))
    throw new Error("Use start.cmd [--prepare | reference | generate | cost].");
  const entry = path.join(workspace, mode ? entries[mode] : "apps/mcp-server/src/main.ts");
  if (mode) {
    const rest = args.slice(1);
    for (let i = 0; i < rest.length; i++) {
      if (
        (mode === "reference" && i > 0) ||
        (mode === "generate" && i === 1) ||
        (mode === "cost" && rest[i - 1] === "--db")
      )
        rest[i] = path.resolve(rest[i]);
    }
    process.argv = [process.execPath, entry, ...rest];
  }
  process.chdir(workspace);
  register(pathToFileURL(path.join(workspace, "e2e/repair-path/ts-resolve-loader.mjs")));
  await import(pathToFileURL(entry).href);
}

main().catch((error) => {
  process.stderr.write("[video-master] " + (error.stack || error.message || String(error)) + "\n");
  process.exitCode = 1;
});
