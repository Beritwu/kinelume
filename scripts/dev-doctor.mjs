#!/usr/bin/env node
/**
 * Local developer environment doctor for svgvideo (Video Master).
 *
 * Read-only diagnostic CLI that checks:
 *   - Node.js version against package.json engines (`>=22.0.0 <25.0.0`)
 *   - pnpm version against pinned `packageManager` (`11.5.3`)
 *   - Python 3 availability (for `commander.py` and `run_quiet.py`)
 *   - Git hooks configuration (`core.hooksPath === .githooks`)
 *   - Local media/sandbox tool binaries on Windows / POSIX:
 *       * Kinocut (`KINOCUT_BIN` or `~/Tools/kinocut-vm-exact-5fd7ce5` / PATH)
 *       * MeloTTS (`~/Tools/melotts` or `MELOTTS_PYTHON`)
 *   - Movie-ecosystem M1–M8 render toolchain:
 *       * Local Chrome (`/usr/bin/google-chrome` / `CHROME_BIN` /
 *         `MOTION_CHROME_BIN` / PATH) for `@motion/renderer-native`
 *       * Local Blender 4.2+ (`~/.local/bin/blender` / `BLENDER_BIN` /
 *         `MOTION_BLENDER_BIN` / PATH) for `@motion/renderer-blender`
 *       * ZERO `remotion` / `@remotion/*` dependencies across workspace manifests
 *   - Disk free headroom (`statfsSync`, warns below 2 GiB)
 *   - Scratch & run-log workspace directory (`D:/svgvideo-work` or temp fallback)
 *
 * Flags:
 *   --json    Output structured JSON report
 *   --strict  Exit non-zero if any required core toolchain check fails
 */

import { spawnSync } from "node:child_process";
import fs, { statfsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function runCmd(cmd, args, timeout = 8000) {
  const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd);
  const res = isWinCmd
    ? spawnSync("cmd.exe", ["/d", "/s", "/c", `${cmd} ${args.join(" ")}`], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout,
      })
    : spawnSync(cmd, args, {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout,
      });
  return {
    ok: !res.error && res.status === 0,
    status: res.status,
    stdout: (res.stdout || "").trim(),
    stderr: (res.stderr || "").trim(),
    error: res.error ? res.error.message : null,
  };
}

function parseSemver(raw) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(raw || ""));
  if (!m) return null;
  return {
    major: Number.parseInt(m[1], 10),
    minor: Number.parseInt(m[2], 10),
    patch: Number.parseInt(m[3], 10),
    version: `${m[1]}.${m[2]}.${m[3]}`,
  };
}

function detectPnpm() {
  const candidates = process.platform === "win32" ? ["pnpm.cmd", "pnpm"] : ["pnpm"];
  for (const bin of candidates) {
    const res = runCmd(bin, ["--version"]);
    if (res.ok && res.stdout) {
      return { ok: true, bin, version: res.stdout.split(/\r?\n/)[0].trim() };
    }
  }
  return { ok: false, bin: null, version: null };
}

function detectPython() {
  const candidates =
    process.platform === "win32" ? ["python", "python3", "py"] : ["python3", "python"];
  for (const bin of candidates) {
    const res = runCmd(bin, ["--version"]);
    const out = res.stdout || res.stderr;
    if (res.ok && out) {
      return { ok: true, bin, version: out.split(/\r?\n/)[0].trim() };
    }
  }
  return { ok: false, bin: null, version: null };
}

function detectKinocut() {
  const home = os.homedir();
  const exe = process.platform === "win32" ? "kino.exe" : "kino";
  const subDir = process.platform === "win32" ? "Scripts" : "bin";
  const candidates = [
    process.env.KINOCUT_BIN,
    path.join(home, "Tools", "kinocut-vm-exact-5fd7ce5", subDir, exe),
    path.join(home, "Tools", "kinocut-pr599-28adc73", subDir, exe),
    path.join(home, "Tools", "kinocut-1.16.0", subDir, exe),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const ver = runCmd(candidate, ["--version"]);
      const help = runCmd(candidate, ["info", "--help"]);
      const supportsExact = help.ok && help.stdout.includes("--exact");
      return {
        found: true,
        bin: candidate,
        fromEnv: candidate === process.env.KINOCUT_BIN,
        version: ver.ok ? ver.stdout.split(/\r?\n/)[0] : "unknown",
        supportsExact,
      };
    }
  }

  const pathProbe = runCmd(exe, ["--version"]);
  if (pathProbe.ok) {
    const help = runCmd(exe, ["info", "--help"]);
    const supportsExact = help.ok && help.stdout.includes("--exact");
    return {
      found: true,
      bin: exe,
      fromEnv: false,
      version: pathProbe.stdout.split(/\r?\n/)[0],
      supportsExact,
    };
  }

  return {
    found: false,
    bin: null,
    fromEnv: false,
    version: null,
    supportsExact: false,
  };
}

function detectFfmpeg() {
  const bin = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  const res = runCmd(bin, ["-version"]);
  if (res.ok && res.stdout) {
    return { found: true, version: res.stdout.split(/\r?\n/)[0].trim() };
  }
  return { found: false, version: null };
}

function detectMeloTts() {
  const home = os.homedir();
  const rootDir = process.env.MELOTTS_ROOT || path.join(home, "Tools", "melotts");
  const candidates = [
    process.env.MELOTTS_PYTHON,
    path.join(rootDir, "venv", "Scripts", "python.exe"),
    path.join(rootDir, ".venv", "Scripts", "python.exe"),
    path.join(rootDir, "Scripts", "python.exe"),
    path.join(rootDir, "venv", "bin", "python"),
    path.join(rootDir, ".venv", "bin", "python"),
  ].filter(Boolean);
  const pinsOk = fs.existsSync(path.join(rootDir, "PINS.json"));
  for (const py of candidates) {
    if (fs.existsSync(py)) {
      return { found: true, path: py, rootDir, pinsOk };
    }
  }
  if (fs.existsSync(rootDir)) {
    return { found: true, path: rootDir, rootDir, pinsOk };
  }
  return { found: false, path: null, rootDir: null, pinsOk: false };
}

/**
 * Local Chrome for `@motion/renderer-native` (M1–M8).
 *
 * Resolution order matches the renderer's own contract: explicit env pin first,
 * then the well-known absolute paths, then PATH. A version is required — a
 * binary that cannot report `--version` is reported as found-but-unknown.
 */
function detectChrome() {
  const home = os.homedir();
  const envBin = process.env.MOTION_CHROME_BIN || process.env.CHROME_BIN || null;
  const absoluteCandidates = [
    envBin,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    path.join(home, ".local", "bin", "google-chrome"),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  const pathCandidates = [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "chrome",
  ];

  const probe = (bin) => {
    const res = runCmd(bin, ["--version"]);
    const out = `${res.stdout || ""}${res.stderr || ""}`.trim();
    return res.ok && out.length > 0 ? out.split(/\r?\n/)[0].trim() : null;
  };

  for (const candidate of absoluteCandidates) {
    if (!fs.existsSync(candidate)) continue;
    const version = probe(candidate);
    return {
      found: true,
      bin: candidate,
      version,
      parsed: parseSemver(version || ""),
      fromEnv: candidate === envBin,
    };
  }
  for (const bin of pathCandidates) {
    const version = probe(bin);
    if (version !== null) {
      return { found: true, bin, version, parsed: parseSemver(version), fromEnv: false };
    }
  }
  return { found: false, bin: null, version: null, parsed: null, fromEnv: false };
}

/** Local Blender 4.2+ for `@motion/renderer-blender` (M3–M8). */
function detectBlender() {
  const home = os.homedir();
  const envBin = process.env.MOTION_BLENDER_BIN || process.env.BLENDER_BIN || null;
  const absoluteCandidates = [
    envBin,
    path.join(home, ".local", "bin", "blender"),
    "/usr/bin/blender",
    "/usr/local/bin/blender",
    "/opt/blender/blender",
    "/Applications/Blender.app/Contents/MacOS/Blender",
  ].filter(Boolean);

  const probe = (bin) => {
    const res = runCmd(bin, ["--version"]);
    const out = `${res.stdout || ""}${res.stderr || ""}`.trim();
    if (!res.ok || out.length === 0) return null;
    const firstLine = out.split(/\r?\n/)[0].trim();
    const parsed = parseSemver(firstLine);
    return { version: firstLine, parsed };
  };

  for (const candidate of absoluteCandidates) {
    if (!fs.existsSync(candidate)) continue;
    const probed = probe(candidate);
    return {
      found: true,
      bin: candidate,
      version: probed?.version ?? null,
      parsed: probed?.parsed ?? null,
      fromEnv: candidate === envBin,
    };
  }
  const onPath = probe("blender");
  if (onPath !== null) {
    return {
      found: true,
      bin: "blender",
      version: onPath.version,
      parsed: onPath.parsed,
      fromEnv: false,
    };
  }
  return { found: false, bin: null, version: null, parsed: null, fromEnv: false };
}

/** Workspace manifests (root + every `apps/*` and `packages/*` member). */
function workspacePackageJsonFiles() {
  const files = [path.join(REPO_ROOT, "package.json")];
  for (const group of ["apps", "packages"]) {
    const groupDir = path.join(REPO_ROOT, group);
    if (!fs.existsSync(groupDir)) continue;
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifest = path.join(groupDir, entry.name, "package.json");
      if (fs.existsSync(manifest)) files.push(manifest);
    }
  }
  return files;
}

/** No `remotion` / `@remotion/*` runtime or dev dependency anywhere (M1-03). */
function detectRemotionDependencies(files) {
  const offenders = [];
  const sections = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
  for (const file of files) {
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      offenders.push(`${path.relative(REPO_ROOT, file)}: unreadable (${error.message})`);
      continue;
    }
    for (const section of sections) {
      const deps = manifest[section];
      if (deps === undefined || deps === null || typeof deps !== "object") continue;
      for (const name of Object.keys(deps)) {
        if (name === "remotion" || name.startsWith("@remotion/")) {
          offenders.push(`${path.relative(REPO_ROOT, file)}:${section}:${name}`);
        }
      }
    }
  }
  return { ok: offenders.length === 0, offenders, scanned: files.length };
}

const DISK_HEADROOM_BYTES = 2 * 1024 ** 3;

/** Free disk headroom for real Chrome/Blender renders (warn below 2 GiB). */
function detectDiskFree(target) {
  try {
    const stats = statfsSync(target);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    return { ok: freeBytes >= DISK_HEADROOM_BYTES, freeBytes, target };
  } catch (error) {
    return { ok: false, freeBytes: null, target, error: error.message };
  }
}

function formatGiB(bytes) {
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const strict = args.includes("--strict");

  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  const expectedPnpm = String(pkg.packageManager || "").replace(/^pnpm@/, "");

  const nodeVer = parseSemver(process.version);
  const nodeOk = Boolean(
    nodeVer &&
    ((nodeVer.major === 22 && nodeVer.minor >= 7) || nodeVer.major === 23 || nodeVer.major === 24),
  );

  const pnpm = detectPnpm();
  const pnpmExact = pnpm.ok && pnpm.version === expectedPnpm;

  const python = detectPython();

  const hooksRes = runCmd("git", ["config", "--get", "core.hooksPath"]);
  const hooksPath = hooksRes.ok ? hooksRes.stdout : "";
  const hooksOk = hooksPath === ".githooks";

  const nodeModulesOk = fs.existsSync(path.join(REPO_ROOT, "node_modules"));
  const mcpMainOk = fs.existsSync(path.join(REPO_ROOT, "apps", "mcp-server", "src", "main.ts"));
  const tsLoaderOk = fs.existsSync(
    path.join(REPO_ROOT, "e2e", "repair-path", "register-ts-loader.mjs"),
  );

  const ffmpeg = detectFfmpeg();
  const kinocut = detectKinocut();
  const melotts = detectMeloTts();
  const chrome = detectChrome();
  const blender = detectBlender();
  const remotion = detectRemotionDependencies(workspacePackageJsonFiles());
  const disk = detectDiskFree(REPO_ROOT);

  const chromeOk = chrome.found && chrome.parsed !== null;
  const blenderOk =
    blender.found &&
    blender.parsed !== null &&
    (blender.parsed.major > 4 || (blender.parsed.major === 4 && blender.parsed.minor >= 2));

  const workRoot =
    process.env.SVGVIDEO_RUN_LOG_DIR ||
    (process.platform === "win32" && fs.existsSync("D:\\")
      ? "D:\\svgvideo-work"
      : path.join(os.tmpdir(), "svgvideo-work"));

  const checks = [
    {
      name: "node",
      required: true,
      status: nodeOk ? "OK" : "FAIL",
      detail: `${process.version} (expected >=22.0.0 <25.0.0)`,
    },
    {
      name: "pnpm",
      required: true,
      status: !pnpm.ok ? "FAIL" : pnpmExact ? "OK" : "WARN",
      detail: pnpm.ok
        ? `${pnpm.version} (packageManager pins ${expectedPnpm})`
        : "pnpm not found in PATH",
    },
    {
      name: "node_modules",
      required: true,
      status: nodeModulesOk ? "OK" : "FAIL",
      detail: nodeModulesOk ? "installed" : "missing (run pnpm install --frozen-lockfile)",
    },
    {
      name: "python",
      required: true,
      status: python.ok ? "OK" : "FAIL",
      detail: python.ok ? `${python.version} (${python.bin})` : "python not found in PATH",
    },
    {
      name: "git_hooks",
      required: false,
      status: hooksOk ? "OK" : "WARN",
      detail: hooksOk
        ? "core.hooksPath=.githooks"
        : `core.hooksPath=${hooksPath || "<unset>"} (recommend: git config core.hooksPath .githooks)`,
    },
    {
      name: "mcp_server_entry",
      required: true,
      status: mcpMainOk && tsLoaderOk ? "OK" : "FAIL",
      detail:
        mcpMainOk && tsLoaderOk
          ? "apps/mcp-server/src/main.ts + register-ts-loader.mjs ready"
          : "missing MCP entry or TS loader",
    },
    {
      name: "ffmpeg",
      required: false,
      status: ffmpeg.found ? "OK" : "WARN",
      detail: ffmpeg.found
        ? ffmpeg.version
        : "not in PATH (required by Kinocut when running KINOCUT_E2E=1)",
    },
    {
      name: "kinocut",
      required: false,
      status: kinocut.found ? (kinocut.supportsExact ? "OK" : "WARN") : "WARN",
      detail: kinocut.found
        ? `${kinocut.bin} (${kinocut.version}, info --exact=${kinocut.supportsExact})`
        : "not detected (optional unless running KINOCUT_E2E=1)",
    },
    {
      name: "melotts",
      required: false,
      status: melotts.found ? (melotts.pinsOk ? "OK" : "WARN") : "WARN",
      detail: melotts.found
        ? `${melotts.path} (PINS.json=${melotts.pinsOk})`
        : "not detected (optional unless running TTS_E2E=1; provision via scripts/cloud/setup-melotts.py)",
    },
    {
      name: "chrome",
      required: true,
      status: chromeOk ? "OK" : "FAIL",
      detail: chrome.found
        ? `${chrome.version ?? "version unknown"} (${chrome.bin}${chrome.fromEnv ? ", env" : ""})`
        : "not found (set CHROME_BIN/MOTION_CHROME_BIN or install /usr/bin/google-chrome)",
    },
    {
      name: "blender_4_2",
      required: true,
      status: blenderOk ? "OK" : "FAIL",
      detail: blender.found
        ? `${blender.version ?? "version unknown"} (${blender.bin}${blender.fromEnv ? ", env" : ""}; requires >=4.2)`
        : "not found (set BLENDER_BIN/MOTION_BLENDER_BIN or install ~/.local/bin/blender)",
    },
    {
      name: "remotion_deps",
      required: true,
      status: remotion.ok ? "OK" : "FAIL",
      detail: remotion.ok
        ? `0 remotion/@remotion deps across ${remotion.scanned} workspace manifests`
        : remotion.offenders.join("; "),
    },
    {
      name: "disk_headroom",
      required: false,
      status: disk.ok ? "OK" : "WARN",
      detail:
        disk.freeBytes !== null
          ? `${formatGiB(disk.freeBytes)} free at ${disk.target} (warn below 2.00 GiB)`
          : `statfs failed at ${disk.target}: ${disk.error ?? "unknown error"}`,
    },
    {
      name: "work_scratch_dir",
      required: false,
      status: "OK",
      detail: workRoot,
    },
  ];

  const requiredFailed = checks.some((c) => c.required && c.status === "FAIL");

  const report = {
    ok: !requiredFailed,
    repoRoot: REPO_ROOT,
    platform: process.platform,
    checks,
    recommendedEnv: {
      ...(kinocut.found ? { KINOCUT_BIN: kinocut.bin } : {}),
      ...(chrome.found ? { CHROME_BIN: chrome.bin } : {}),
      ...(blender.found ? { BLENDER_BIN: blender.bin } : {}),
      SVGVIDEO_RUN_LOG_DIR: path.join(workRoot, "run-logs"),
    },
  };

  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write("=== svgvideo Developer Environment Doctor ===\n");
    for (const c of checks) {
      const badge = c.status === "OK" ? "[OK]  " : c.status === "WARN" ? "[WARN]" : "[FAIL]";
      process.stdout.write(`${badge} ${c.name.padEnd(18)} ${c.detail}\n`);
    }
    if (kinocut.found && !kinocut.fromEnv) {
      if (process.platform === "win32") {
        process.stdout.write("\nSuggested PowerShell env for gated E2E:\n");
        process.stdout.write(`  $env:KINOCUT_BIN = "${kinocut.bin}"\n`);
      } else {
        process.stdout.write("\nSuggested shell env for gated E2E:\n");
        process.stdout.write(`  export KINOCUT_BIN="${kinocut.bin}"\n`);
      }
    }
  }

  if (strict && requiredFailed) {
    process.exit(1);
  }
}

main();
