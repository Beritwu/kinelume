// M3-01 Blender Cycles Renderer — sandboxed headless Blender engine.
//
// Launches the real Blender binary in background/factory-startup mode, feeds it
// a frozen job JSON, and verifies every PNG it writes. The process is fully
// isolated from the caller's scene state:
//   - `--background`           no UI/GPU context,
//   - `--factory-startup`      ignore user preferences/add-ons,
//   - `--disable-autoexec`     never run auto-execution scripts,
//   - `--python-exit-code 1`   a bridge failure becomes a non-zero exit code.
//
// Failure handling is closed by design: a missing binary, a non-zero exit, a
// timeout (SIGTERM -> SIGKILL) or a malformed PNG all throw a typed
// `BlenderRendererError`, and the throwaway job directory is always removed in
// `try/finally`.

import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { availableParallelism, homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";

import type {
  BlenderFramesResult,
  BlenderRenderEngine,
  BlenderRenderRequest,
  BlenderRenderedFrame,
  BlenderTempCleanupReport,
} from "./contracts.js";
import { BLENDER_DEFAULT_TIMEOUT_MS } from "./contracts.js";
import { BlenderRendererError } from "./errors.js";
import { sha256OfBuffer } from "./hash.js";
import { assertNotSymlinkTarget } from "./output-path-lock.js";
import { readPngIhdr } from "./png.js";
import { assertValidScreenImagePath } from "./screen-image.js";
import { BLENDER_TEMP_PREFIX, withTempRenderDir } from "./temp-cleanup.js";

/** The strict sandbox flags every Blender invocation receives. */
export const BLENDER_SANDBOX_FLAGS = Object.freeze([
  "--background",
  "--factory-startup",
  "--disable-autoexec",
  "--python-exit-code",
  "1",
] as const);

/** Absolute path to the Python bridge shipped beside this module. */
export const BLENDER_BRIDGE_PATH = fileURLToPath(new URL("./blender-bridge.py", import.meta.url));

/** Default grace period between SIGTERM and SIGKILL. */
export const DEFAULT_BLENDER_KILL_GRACE_MS = 2_000;

/** Maximum captured stdout/stderr bytes kept for diagnostics. */
export const DEFAULT_BLENDER_MAX_LOG_BYTES = 64_000;

/** Where Blender may be found when no explicit path is supplied. */
export interface BlenderBinaryResolution {
  readonly binary: string | null;
  readonly source: "explicit" | "MOTION_BLENDER_BIN" | "BLENDER_BIN" | "home" | "PATH" | "missing";
}

/** True when `candidate` is an executable regular file. */
function isExecutable(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the Blender binary.
 *
 * Order: `explicit` -> `MOTION_BLENDER_BIN` -> `BLENDER_BIN` ->
 * `~/.local/bin/blender` -> `PATH`. `null` means no usable binary was found and
 * the engine must fail closed with `BLENDER_BINARY_NOT_FOUND`.
 */
export function resolveBlenderBinary(explicit?: string): string | null {
  return describeBlenderBinaryResolution(explicit).binary;
}

/** Same resolution as {@link resolveBlenderBinary}, with provenance. */
export function describeBlenderBinaryResolution(explicit?: string): BlenderBinaryResolution {
  if (explicit !== undefined && explicit.length > 0 && isExecutable(explicit)) {
    return { binary: explicit, source: "explicit" };
  }
  const motionBinary = process.env.MOTION_BLENDER_BIN;
  if (motionBinary !== undefined && motionBinary.length > 0 && isExecutable(motionBinary)) {
    return { binary: motionBinary, source: "MOTION_BLENDER_BIN" };
  }
  const blenderBinary = process.env.BLENDER_BIN;
  if (blenderBinary !== undefined && blenderBinary.length > 0 && isExecutable(blenderBinary)) {
    return { binary: blenderBinary, source: "BLENDER_BIN" };
  }
  const homeCandidate = join(homedir(), ".local", "bin", "blender");
  if (isExecutable(homeCandidate)) {
    return { binary: homeCandidate, source: "home" };
  }
  const pathEntries = (process.env.PATH ?? "").split(delimiter);
  for (const entry of pathEntries) {
    if (entry.length === 0) continue;
    const candidate = join(entry, "blender");
    if (isExecutable(candidate)) {
      return { binary: candidate, source: "PATH" };
    }
  }
  return { binary: null, source: "missing" };
}

/** Build the full Blender argv for one frozen job. */
export function buildBlenderArgs(bridgePath: string, jobPath: string): string[] {
  return [...BLENDER_SANDBOX_FLAGS, "--python", bridgePath, "--", jobPath];
}

/** Options for {@link createBlenderRenderEngine}. */
export interface BlenderRenderEngineOptions {
  /** Explicit Blender binary; otherwise resolved as documented. */
  readonly blenderBinary?: string;
  /** Per-call wall-clock budget; defaults to 600 s. */
  readonly timeoutMs?: number;
  /** Parent directory for throwaway job dirs; defaults to `os.tmpdir()`. */
  readonly tempRoot?: string;
  /** Cycles thread count; defaults to `min(8, availableParallelism())`. */
  readonly threads?: number;
  /** Grace period between SIGTERM and SIGKILL; defaults to 2 s. */
  readonly killGraceMs?: number;
  /** Maximum stdout/stderr bytes retained in errors; defaults to 64 KiB. */
  readonly maxLogBytes?: number;
  /** Injected bridge path (tests); defaults to the shipped `blender-bridge.py`. */
  readonly bridgePath?: string;
}

interface SpawnOutcome {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

function invalidInput(message: string): never {
  throw new BlenderRendererError("BLENDER_INVALID_INPUT", message);
}

function appendBounded(current: string, chunk: string, limit: number): string {
  if (current.length >= limit) return current;
  return (current + chunk).slice(0, limit);
}

function tail(text: string, limit = 4_000): string {
  return text.length <= limit ? text : text.slice(text.length - limit);
}

function validateRequest(request: BlenderRenderRequest): void {
  const { width, height, fps, durationInFrames, frames } = request;
  if (request.document.slots.screenImagePath !== undefined) {
    assertValidScreenImagePath(request.document.slots.screenImagePath);
  }
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    invalidInput(
      `width/height must be positive integers, received ${String(width)}×${String(height)}`,
    );
  }
  if (!Number.isInteger(fps) || fps <= 0) {
    invalidInput(`fps must be a positive integer, received ${String(fps)}`);
  }
  if (!Number.isInteger(durationInFrames) || durationInFrames < 1) {
    invalidInput(
      `durationInFrames must be a positive integer, received ${String(durationInFrames)}`,
    );
  }
  if (frames.length === 0) {
    invalidInput("at least one frame must be requested");
  }
  for (const frame of frames) {
    if (!Number.isInteger(frame.frame) || frame.frame < 0) {
      invalidInput(`frame ${String(frame.frame)} must be a non-negative integer`);
    }
    if (!Number.isInteger(frame.seed) || frame.seed < 0 || frame.seed > 2_147_483_647) {
      invalidInput(`frame ${frame.frame} seed must be a 31-bit non-negative integer`);
    }
    if (frame.outputPath.includes("\0")) {
      throw new BlenderRendererError(
        "BLENDER_OUTPUT_PATH_REJECTED",
        "output path must not contain a null byte",
      );
    }
    if (!isAbsolute(frame.outputPath)) {
      throw new BlenderRendererError(
        "BLENDER_OUTPUT_PATH_REJECTED",
        `output path must be absolute: ${frame.outputPath}`,
      );
    }
    if (frame.outputPath.split(/[\\/]+/).includes("..")) {
      throw new BlenderRendererError(
        "BLENDER_OUTPUT_PATH_REJECTED",
        `output path contains a literal ".." segment: ${frame.outputPath}`,
      );
    }
  }
}

async function runBlender(
  binary: string,
  args: string[],
  options: {
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly killGraceMs: number;
    readonly maxLogBytes: number;
  },
): Promise<SpawnOutcome> {
  return await new Promise<SpawnOutcome>((resolve, reject) => {
    const child = spawn(binary, args, {
      cwd: options.cwd,
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const timeout = setTimeout(() => {
      timedOut = true;
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill("SIGKILL");
          }
        }, options.killGraceMs).unref();
      }
    }, options.timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout = appendBounded(stdout, chunk, options.maxLogBytes);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr = appendBounded(stderr, chunk, options.maxLogBytes);
    });

    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(
        new BlenderRendererError(
          "BLENDER_PROCESS_FAILED",
          `failed to launch Blender (${binary}): ${error.message}`,
          { cause: error },
        ),
      );
    });

    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve({ code, signal, timedOut, stdout, stderr });
    });
  });
}

/**
 * Build a production Blender engine bound to the local Cycles install.
 */
export function createBlenderRenderEngine(
  options: BlenderRenderEngineOptions = {},
): BlenderRenderEngine {
  const defaultTimeoutMs = options.timeoutMs ?? BLENDER_DEFAULT_TIMEOUT_MS;
  const killGraceMs = options.killGraceMs ?? DEFAULT_BLENDER_KILL_GRACE_MS;
  const maxLogBytes = options.maxLogBytes ?? DEFAULT_BLENDER_MAX_LOG_BYTES;
  const threads = options.threads ?? Math.min(8, availableParallelism());
  const bridgePath = options.bridgePath ?? BLENDER_BRIDGE_PATH;
  let lastCleanup: BlenderTempCleanupReport = { removed: [], failed: [], complete: true };

  async function renderFrames(request: BlenderRenderRequest): Promise<BlenderFramesResult> {
    validateRequest(request);

    const resolution = describeBlenderBinaryResolution(options.blenderBinary);
    if (resolution.binary === null) {
      throw new BlenderRendererError(
        "BLENDER_BINARY_NOT_FOUND",
        "no Blender binary found (set MOTION_BLENDER_BIN/BLENDER_BIN or install at ~/.local/bin/blender)",
      );
    }
    if (!existsSync(bridgePath)) {
      throw new BlenderRendererError(
        "BLENDER_PROCESS_FAILED",
        `Blender bridge script is missing: ${bridgePath}`,
      );
    }
    for (const frame of request.frames) {
      await mkdir(dirname(frame.outputPath), { recursive: true });
      await assertNotSymlinkTarget(frame.outputPath);
    }

    const payload = {
      width: request.width,
      height: request.height,
      fps: request.fps,
      durationInFrames: request.durationInFrames,
      stage: request.document.stage,
      slots: request.document.slots,
      renderSettings: request.document.renderSettings,
      motionBlur: {
        enabled: request.document.camera.motionBlur.enabled,
        shutter: request.document.camera.motionBlur.shutter,
      },
      threads: request.threads ?? threads,
      frames: request.frames.map((frame) => ({
        frame: frame.frame,
        seed: frame.seed,
        outputPath: frame.outputPath,
        cameraPose: frame.cameraPose,
      })),
    };

    return await withTempRenderDir(
      BLENDER_TEMP_PREFIX,
      async (tempDir) => {
        const jobPath = join(tempDir, "job.json");
        await writeFile(jobPath, JSON.stringify(payload), "utf8");

        const timeoutMs = request.timeoutMs ?? defaultTimeoutMs;
        const outcome = await runBlender(
          resolution.binary as string,
          buildBlenderArgs(bridgePath, jobPath),
          { cwd: tempDir, timeoutMs, killGraceMs, maxLogBytes },
        );

        if (outcome.timedOut) {
          throw new BlenderRendererError(
            "BLENDER_TIMEOUT",
            `Blender did not finish within ${timeoutMs} ms; last stderr: ${tail(outcome.stderr) || "<empty>"}`,
          );
        }
        if (outcome.code !== 0) {
          throw new BlenderRendererError(
            "BLENDER_PROCESS_FAILED",
            `Blender exited with ${outcome.code === null ? `signal ${String(outcome.signal)}` : `code ${outcome.code}`}; stderr: ${tail(outcome.stderr) || "<empty>"}`,
          );
        }

        const rendered: BlenderRenderedFrame[] = [];
        const expectedColorType = request.document.renderSettings.transparentBackground ? 6 : 2;
        for (const job of request.frames) {
          let bytes: Buffer;
          try {
            bytes = await readFile(job.outputPath);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
              throw new BlenderRendererError(
                "BLENDER_CAPTURE_FAILED",
                `Blender did not write frame ${job.frame} to ${job.outputPath}; stderr: ${tail(outcome.stderr) || "<empty>"}`,
                { frame: job.frame, cause: error },
              );
            }
            throw new BlenderRendererError(
              "BLENDER_CAPTURE_FAILED",
              `cannot read frame ${job.frame} at ${job.outputPath}: ${error instanceof Error ? error.message : String(error)}`,
              { frame: job.frame, cause: error },
            );
          }

          let header;
          try {
            header = readPngIhdr(bytes);
          } catch (error) {
            throw new BlenderRendererError(
              "BLENDER_CAPTURE_FAILED",
              `frame ${job.frame} is not a valid PNG: ${error instanceof Error ? error.message : String(error)}`,
              { frame: job.frame, cause: error },
            );
          }
          if (header.width !== request.width || header.height !== request.height) {
            throw new BlenderRendererError(
              "BLENDER_CAPTURE_FAILED",
              `frame ${job.frame} is ${header.width}×${header.height}, expected ${request.width}×${request.height}`,
              { frame: job.frame },
            );
          }
          if (header.colorType !== expectedColorType) {
            throw new BlenderRendererError(
              "BLENDER_CAPTURE_FAILED",
              `frame ${job.frame} has PNG color type ${header.colorType}, expected ${expectedColorType} (${expectedColorType === 6 ? "RGBA" : "RGB"})`,
              { frame: job.frame },
            );
          }

          const diagnostics: readonly DiagnosticEnvelope[] = [];
          rendered.push({
            frame: job.frame,
            contentHash: sha256OfBuffer(bytes),
            width: header.width,
            height: header.height,
            colorType: header.colorType,
            png: bytes,
            outputPath: job.outputPath,
            diagnostics,
          });
        }

        return { frames: rendered, diagnostics: [] };
      },
      {
        ...(options.tempRoot === undefined ? {} : { baseDir: options.tempRoot }),
        onCleanup: (report) => {
          lastCleanup = report;
        },
      },
    );
  }

  return {
    renderFrames,
    lastCleanupReport(): BlenderTempCleanupReport {
      return lastCleanup;
    },
    async dispose(): Promise<void> {
      // Each render is a short-lived subprocess; nothing persists to dispose.
    },
  };
}

/** Exposed for tests: the shared temp root the engine uses by default. */
export function blenderDefaultTempRoot(): string {
  return tmpdir();
}
