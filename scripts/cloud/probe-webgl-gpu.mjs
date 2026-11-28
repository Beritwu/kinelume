#!/usr/bin/env node
/**
 * Headless Chrome Hardware WebGL / ANGLE GPU Probe for Cloud & Google Colab.
 *
 * Launches the locked Chrome build (`154.0.8037.57`) or Remotion Headless Shell
 * with a chosen ANGLE backend (`gl`, `vulkan`, `d3d11`, `metal`, `swiftshader`),
 * reads `WEBGL_debug_renderer_info` (`UNMASKED_VENDOR_WEBGL` + `UNMASKED_RENDERER_WEBGL`),
 * and verifies whether hardware GPU acceleration is active vs software fallback.
 *
 * Usage:
 *   node scripts/cloud/probe-webgl-gpu.mjs                      # Auto-try gl, vulkan (Linux) or d3d11 (Win)
 *   node scripts/cloud/probe-webgl-gpu.mjs --backend gl         # Explicit ANGLE backend
 *   node scripts/cloud/probe-webgl-gpu.mjs --require-hardware   # Exit 1 if software rasterizer
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const LOCKED_CHROME_VERSION = "154.0.8037.57";

const SOFTWARE_MARKERS = [
  "swiftshader",
  "llvmpipe",
  "softpipe",
  "software rasterizer",
  "microsoft basic render",
  "mesa offscreen",
];

function isSoftware(renderer) {
  if (!renderer || typeof renderer !== "string") return true;
  const low = renderer.toLowerCase();
  return SOFTWARE_MARKERS.some((m) => low.includes(m));
}

async function resolveChromeExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const canvasPkgJson = path.join(REPO_ROOT, "packages", "renderer-canvas", "package.json");
  const reqFromCanvas = createRequire(canvasPkgJson);
  const browsers = reqFromCanvas("@puppeteer/browsers");
  const cacheDir =
    process.env.PUPPETEER_CACHE_DIR || path.join(os.homedir(), ".cache", "puppeteer");
  const platform = browsers.detectBrowserPlatform();
  const exe = browsers.computeExecutablePath({
    browser: browsers.Browser.CHROME,
    buildId: LOCKED_CHROME_VERSION,
    cacheDir,
    platform,
  });
  if (fs.existsSync(exe)) {
    return exe;
  }
  throw new Error(
    `Locked Chrome ${LOCKED_CHROME_VERSION} not found at ${exe}. Run: pnpm --filter @motion/renderer-canvas exec puppeteer browsers install chrome@${LOCKED_CHROME_VERSION}`,
  );
}

async function probeBackend(puppeteerCore, executablePath, backend) {
  const args = [
    "--headless=new",
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--ignore-gpu-blocklist",
    "--force_high_performance_gpu",
    `--use-angle=${backend}`,
  ];
  if (process.platform === "linux" && backend !== "swiftshader") {
    args.push("--use-gl=angle", "--enable-gpu");
    if (backend === "vulkan") {
      args.push("--use-vulkan=native", "--disable-vulkan-surface");
    }
  }

  let browser;
  try {
    browser = await puppeteerCore.launch({
      executablePath,
      headless: false, // `--headless=new` passed explicitly in args
      args,
    });
    const version = await browser.version();
    const page = await browser.newPage();
    const info = await page.evaluate(() => {
      const doc = /** @type {any} */ (globalThis).document;
      const canvas = doc.createElement("canvas");
      const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
      if (!gl) {
        return { ok: false, reason: "WebGL context creation returned null" };
      }
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      const vendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
      const renderer = dbg
        ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER);
      const glVersion = gl.getParameter(gl.VERSION);
      return { ok: true, vendor, renderer, glVersion };
    });
    return {
      backend,
      browserVersion: version,
      ...info,
      softwareFallback: info.ok ? isSoftware(info.renderer) : true,
    };
  } catch (err) {
    return {
      backend,
      ok: false,
      softwareFallback: true,
      reason: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const requireHardware = argv.includes("--require-hardware");
  const backendIdx = argv.indexOf("--backend");
  const explicitBackend = backendIdx >= 0 ? argv[backendIdx + 1] : null;

  const canvasPkgJson = path.join(REPO_ROOT, "packages", "renderer-canvas", "package.json");
  const reqFromCanvas = createRequire(canvasPkgJson);
  const puppeteerCore = reqFromCanvas("puppeteer-core");
  const executablePath = await resolveChromeExecutable();

  const backends = explicitBackend
    ? [explicitBackend]
    : process.platform === "win32"
      ? ["d3d11", "swiftshader"]
      : ["vulkan", "gl-egl", "gl", "swiftshader"];

  const results = [];
  for (const backend of backends) {
    const res = await probeBackend(puppeteerCore, executablePath, backend);
    results.push(res);
  }

  const bestHardware = results.find((r) => r.ok && !r.softwareFallback) || null;
  const summary = {
    platform: process.platform,
    chromeExecutable: executablePath,
    hardwareAccelerated: Boolean(bestHardware),
    recommendedAngleBackend: bestHardware ? bestHardware.backend : null,
    results,
  };

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);

  if (requireHardware && !bestHardware) {
    process.stderr.write(
      "\n[FAIL] No hardware-accelerated WebGL backend detected (all backends fell back to software or failed).\n",
    );
    process.exit(1);
  }
}

main().catch((err) => {
  process.stderr.write(
    `[ERROR] ${err instanceof Error ? err.stack || err.message : String(err)}\n`,
  );
  process.exit(1);
});
