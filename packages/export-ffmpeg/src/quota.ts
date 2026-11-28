// N05-04 FFmpeg On-Demand Export — client-side resource quota (I-4).
//
// ARCHITECTURE.md §3 I-4 requires the triple defense: byte ceiling + wall-clock
// timeout + complete process-tree cleanup, covering the FFmpeg path. kinocut
// already enforces these internally (FF-4), but this client enforces them again
// around the kinocut process so a hung or runaway kinocut cannot hang the
// caller. This is deliberately a second layer, not a replacement, and it never
// invokes FFmpeg itself — only the kinocut process it already owns.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";

import { ExportError } from "./errors.js";

/** Bounded process-runner options. */
export interface BoundedProcessOptions {
  readonly timeoutMs: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
}

/** Raw, quota-enforced observation of a finished (or killed) process. */
export interface BoundedProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly stdoutBytes: number;
  readonly stderrBytes: number;
  readonly wallClockMs: number;
}

/** Extra wall-clock grace after a kill before we stop waiting for `close`. */
const KILL_GRACE_MS = 10_000;

class ByteCapCollector {
  private readonly chunks: Buffer[] = [];
  private length = 0;

  constructor(
    private readonly maxBytes: number,
    private readonly label: string,
  ) {}

  push(chunk: Buffer): void {
    this.length += chunk.length;
    if (this.length > this.maxBytes) {
      throw new ExportError(
        "KINOCUT_OUTPUT_LIMIT",
        `${this.label} exceeded ${this.maxBytes} bytes; process tree will be killed`,
      );
    }
    this.chunks.push(chunk);
  }

  get bytes(): number {
    return this.length;
  }

  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

/**
 * Kill a child process and its whole tree.
 *
 * Windows uses `taskkill /T /F`; POSIX signals the process group (the child is
 * spawned detached so it leads a new group). Best-effort: a missing process is
 * not an error.
 */
export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  } catch {
    // best-effort cleanup only
  }
}

/**
 * Spawn `command` with a structured argv (NEVER a shell line), enforce the
 * stdout/stderr byte ceilings and the wall-clock timeout, and clean up the
 * whole process tree on any breach.
 *
 * `shell` is explicitly `false`, so no shell parsing/injection surface exists
 * here; this function never builds a command string or a filtergraph.
 */
export function runBoundedProcess(
  command: string,
  args: readonly string[],
  options: BoundedProcessOptions,
): Promise<BoundedProcessResult> {
  const now = options.now ?? Date.now;
  const startedAt = now();

  return new Promise<BoundedProcessResult>((resolvePromise, rejectPromise) => {
    let settled = false;
    let timedOut = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;

    const child = spawn(command, [...args], {
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
    });

    const stdout = new ByteCapCollector(options.maxStdoutBytes, "kinocut stdout");
    const stderr = new ByteCapCollector(options.maxStderrBytes, "kinocut stderr");

    const clearTimers = (): void => {
      clearTimeout(timer);
      if (graceTimer !== undefined) clearTimeout(graceTimer);
    };

    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimers();
      fn();
    };

    const killAndReject = (error: ExportError): void => {
      killProcessTree(child);
      settle(() => rejectPromise(error));
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
      graceTimer = setTimeout(() => {
        settle(() =>
          rejectPromise(
            new ExportError(
              "KINOCUT_TIMEOUT",
              `kinocut did not exit within ${options.timeoutMs} ms and did not die after kill`,
            ),
          ),
        );
      }, KILL_GRACE_MS);
    }, options.timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      try {
        stdout.push(chunk);
      } catch (error) {
        killAndReject(error as ExportError);
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      try {
        stderr.push(chunk);
      } catch (error) {
        killAndReject(error as ExportError);
      }
    });

    child.on("error", (error) => {
      settle(() =>
        rejectPromise(
          new ExportError(
            "KINOCUT_FAILED",
            `failed to start kinocut (${command}): ${error.message}`,
            { cause: error },
          ),
        ),
      );
    });

    child.on("close", (code) => {
      settle(() =>
        resolvePromise({
          exitCode: code ?? -1,
          stdout: stdout.text(),
          stderr: stderr.text(),
          timedOut,
          stdoutBytes: stdout.bytes,
          stderrBytes: stderr.bytes,
          wallClockMs: now() - startedAt,
        }),
      );
    });
  });
}
