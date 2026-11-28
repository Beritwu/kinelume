// StudioWright (`umutkocak/studiowright`) execution adapter for Google Flow & Flow Music.
//
// Drives the user's own signed-in Chrome profile via the local `sw` CLI:
//   - Images: `sw image "<prompt>" --out <dir> --json`
//   - Video:  `sw video "<prompt>" --out <dir> --json [--max-credits N] [--dry-run]`
//   - Music:  `sw music create "<prompt>" --format wav --out <dir> --json`
//
// Zero API keys, zero cookie exports, zero CAPTCHA solvers.

import { execFile } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const STUDIOWRIGHT_IMAGE_MODELS = [
  "nano-banana-2.1",
  "nano-banana-pro",
  "nano-banana-2-lite",
] as const;
export type StudioWrightImageModel = (typeof STUDIOWRIGHT_IMAGE_MODELS)[number];

export const STUDIOWRIGHT_VIDEO_MODELS = [
  "omni-flash",
  "omni-flash-1.2",
  "veo-lite",
  "veo-fast",
  "veo-quality",
] as const;
export type StudioWrightVideoModel = (typeof STUDIOWRIGHT_VIDEO_MODELS)[number];

export const STUDIOWRIGHT_MUSIC_MODELS = ["lyria-3.5", "lyria-3-pro"] as const;
export type StudioWrightMusicModel = (typeof STUDIOWRIGHT_MUSIC_MODELS)[number];

export type StudioWrightKind = "image" | "video" | "audio";

export interface StudioWrightGenerateRequest {
  readonly kind: StudioWrightKind;
  readonly prompt: string;
  readonly outDir: string;
  readonly model?: string;
  readonly aspect?: "16:9" | "4:3" | "1:1" | "3:4" | "9:16";
  readonly size?: string;
  readonly resolution?: "360p" | "720p";
  readonly durationSec?: number;
  readonly bpm?: number;
  readonly length?: string;
  readonly format?: "wav" | "m4a" | "mp3";
  readonly seed?: number;
  readonly maxCredits?: number;
  readonly dryRun?: boolean;
}

export interface StudioWrightCommandOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export type StudioWrightCommandRunner = (
  binary: string,
  args: readonly string[],
  options?: { readonly timeoutMs?: number },
) => Promise<StudioWrightCommandOutput>;

export interface StudioWrightGenerateResult {
  readonly dryRun: boolean;
  readonly files: readonly string[];
  readonly credits?: number;
  readonly rawJson: unknown;
  readonly command: readonly string[];
}

export interface StudioWrightRunOptions {
  readonly binary?: string;
  readonly timeoutMs?: number;
  readonly runner?: StudioWrightCommandRunner;
}

const DEFAULT_TIMEOUT_MS = 600_000;
const MEDIA_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".mp4",
  ".wav",
  ".mp3",
  ".m4a",
]);

/** Resolve the `sw` executable path across env override, `~/.local/bin/sw`, and `PATH`. */
export function resolveStudioWrightBinary(override?: string): string {
  if (override && override.trim().length > 0) return override.trim();
  const envBin = process.env["STUDIOWRIGHT_BIN"];
  if (envBin && envBin.trim().length > 0) return envBin.trim();
  const localBin = join(homedir(), ".local", "bin", "sw");
  if (existsSync(localBin)) return localBin;
  return "sw";
}

/** Build validated CLI arguments for `sw image`, `sw video`, or `sw music create`. */
export function buildStudioWrightArgs(request: StudioWrightGenerateRequest): readonly string[] {
  const prompt = request.prompt.trim();
  if (!prompt) {
    throw new Error("StudioWright prompt must be a non-empty string");
  }
  if (!request.outDir.trim()) {
    throw new Error("StudioWright outDir must be a non-empty path");
  }

  if (request.kind === "image") {
    const args: string[] = ["image", prompt, "--count", "1", "--out", request.outDir, "--json"];
    if (request.model) args.push("--model", request.model);
    if (request.aspect) args.push("--aspect", request.aspect);
    if (request.size) args.push("--size", request.size);
    return args;
  }

  if (request.kind === "video") {
    const args: string[] = ["video", prompt, "--count", "1", "--out", request.outDir, "--json"];
    if (request.model) args.push("--model", request.model);
    if (request.aspect === "16:9" || request.aspect === "9:16") {
      args.push("--aspect", request.aspect);
    }
    if (request.resolution) args.push("--resolution", request.resolution);
    if (request.durationSec !== undefined && Number.isFinite(request.durationSec)) {
      args.push("--duration", String(Math.round(request.durationSec)));
    }
    if (request.size) args.push("--size", request.size);
    if (request.maxCredits !== undefined && Number.isFinite(request.maxCredits)) {
      args.push("--max-credits", String(Math.max(0, Math.floor(request.maxCredits))));
    }
    if (request.dryRun) args.push("--dry-run");
    return args;
  }

  // audio -> `sw music create`
  const args: string[] = [
    "music",
    "create",
    prompt,
    "--format",
    request.format ?? "wav",
    "--out",
    request.outDir,
    "--json",
  ];
  if (request.model) args.push("--model", request.model);
  if (request.bpm !== undefined && Number.isFinite(request.bpm)) {
    args.push("--bpm", String(Math.round(request.bpm)));
  }
  if (request.length) args.push("--length", request.length);
  if (request.seed !== undefined && Number.isSafeInteger(request.seed)) {
    args.push("--seed", String(request.seed));
  }
  return args;
}

function collectPathsFromJson(value: unknown, outDir: string, acc: Set<string>): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    const lower = trimmed.toLowerCase();
    for (const ext of MEDIA_EXTENSIONS) {
      if (lower.endsWith(ext)) {
        const candidate = resolve(outDir, trimmed);
        if (existsSync(trimmed)) acc.add(resolve(trimmed));
        else if (existsSync(candidate)) acc.add(candidate);
        else acc.add(trimmed);
        return;
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPathsFromJson(item, outDir, acc);
    return;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    for (const key of [
      "path",
      "file",
      "file_path",
      "filepath",
      "output",
      "files",
      "paths",
      "saved",
      "downloaded",
      "items",
      "songs",
      "media",
    ]) {
      if (key in record) collectPathsFromJson(record[key], outDir, acc);
    }
  }
}

function extractCredits(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ["credits", "price_credits", "cost_credits", "estimated_credits", "price"]) {
    const v = record[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return undefined;
}

function scanMediaFilesInDir(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir);
  const found: Array<{ path: string; mtimeMs: number }> = [];
  for (const name of entries) {
    const full = join(dir, name);
    const lower = name.toLowerCase();
    let isMedia = false;
    for (const ext of MEDIA_EXTENSIONS) {
      if (lower.endsWith(ext)) {
        isMedia = true;
        break;
      }
    }
    if (!isMedia) continue;
    try {
      const st = statSync(full);
      if (st.isFile() && st.size > 0) {
        found.push({ path: full, mtimeMs: st.mtimeMs });
      }
    } catch {
      // ignore transient files
    }
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.map((f) => f.path);
}

/** Parse `--json` output from StudioWright and locate downloaded media file(s). */
export function parseStudioWrightOutput(
  stdout: string,
  outDir: string,
): { readonly rawJson: unknown; readonly files: readonly string[]; readonly credits?: number } {
  const trimmed = stdout.trim();
  let rawJson: unknown = null;
  if (trimmed.length > 0) {
    try {
      rawJson = JSON.parse(trimmed);
    } catch {
      const firstBrace = trimmed.indexOf("{");
      const lastBrace = trimmed.lastIndexOf("}");
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        try {
          rawJson = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
        } catch {
          rawJson = { rawStdout: trimmed };
        }
      } else {
        rawJson = { rawStdout: trimmed };
      }
    }
  }

  const collected = new Set<string>();
  collectPathsFromJson(rawJson, outDir, collected);
  const files = collected.size > 0 ? [...collected] : scanMediaFilesInDir(outDir);
  const credits = extractCredits(rawJson);
  return {
    rawJson,
    files,
    ...(credits !== undefined ? { credits } : {}),
  };
}

/** Default Node `execFile` runner for the local `sw` CLI. */
export const defaultStudioWrightRunner: StudioWrightCommandRunner = (binary, args, options) =>
  new Promise((resolvePromise, rejectPromise) => {
    const envPath = process.env["PATH"] ?? "";
    const localBinDir = join(homedir(), ".local", "bin");
    const mergedPath = envPath.includes(localBinDir) ? envPath : `${localBinDir}:${envPath}`;
    execFile(
      binary,
      [...args],
      {
        timeout: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, PATH: mergedPath },
      },
      (error, stdout, stderr) => {
        if (error) {
          const errno = error as NodeJS.ErrnoException;
          if (errno.code === "ENOENT") {
            rejectPromise(
              new Error(
                `StudioWright CLI ("${binary}") not found. Install with: uv tool install git+https://github.com/umutkocak/studiowright`,
              ),
            );
            return;
          }
          const exitCode = typeof errno.code === "number" ? errno.code : 1;
          resolvePromise({
            stdout: typeof stdout === "string" ? stdout : String(stdout ?? ""),
            stderr: typeof stderr === "string" ? stderr : String(stderr ?? error.message),
            exitCode,
          });
          return;
        }
        resolvePromise({
          stdout: typeof stdout === "string" ? stdout : String(stdout ?? ""),
          stderr: typeof stderr === "string" ? stderr : String(stderr ?? ""),
          exitCode: 0,
        });
      },
    );
  });

/** Execute a StudioWright generation command (`sw image` / `sw video` / `sw music create`). */
export async function runStudioWright(
  request: StudioWrightGenerateRequest,
  options?: StudioWrightRunOptions,
): Promise<StudioWrightGenerateResult> {
  const binary = resolveStudioWrightBinary(options?.binary);
  const args = buildStudioWrightArgs(request);
  const runner = options?.runner ?? defaultStudioWrightRunner;
  const output = await runner(binary, args, {
    timeoutMs: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });

  if (output.exitCode !== 0) {
    const detail = (output.stderr || output.stdout).trim();
    const loginHint =
      request.kind === "audio"
        ? "Run `sw auth login --url https://www.flowmusic.app/` to sign in to Google Flow Music."
        : "Run `sw auth login` to sign in to Google Flow.";
    throw new Error(
      `StudioWright exited with code ${output.exitCode}: ${detail || "unknown error"}. ${loginHint}`,
    );
  }

  const parsed = parseStudioWrightOutput(output.stdout, request.outDir);
  if (!request.dryRun && parsed.files.length === 0) {
    throw new Error(
      `StudioWright succeeded but produced no media file in ${request.outDir}. stdout=${output.stdout.slice(0, 400)}`,
    );
  }

  return {
    dryRun: Boolean(request.dryRun),
    files: parsed.files,
    ...(parsed.credits !== undefined ? { credits: parsed.credits } : {}),
    rawJson: parsed.rawJson,
    command: [binary, ...args],
  };
}
