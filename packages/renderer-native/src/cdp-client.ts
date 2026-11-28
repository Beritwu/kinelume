// M1-01 Native Chrome CDP Renderer — minimal Chrome DevTools Protocol client.
//
// Deliberately dependency-free: it speaks raw CDP over Node 22's built-in
// `WebSocket` and launches the local Chrome binary itself. No Puppeteer or
// Playwright is involved, so there is no bundled browser download and no
// hidden profile/cache tree beyond the one temp directory this module owns.
//
// Responsibilities:
//   - launch Chrome in headless, network-disabled mode on an ephemeral port,
//   - parse `DevTools listening on ws://…` from stderr,
//   - create/attach N concurrent page targets (`flatten: true` sessions),
//   - drive `Page.setDocumentContent`, `Runtime.evaluate` and PNG screenshots,
//   - tear down the WebSocket, the process tree and the profile directory.

import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants as fsConstants } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { NativeTempCleanupReport } from "./contracts.js";
import { NativeRendererError } from "./errors.js";
import { NATIVE_TEMP_PREFIX, removeTempDir } from "./temp-cleanup.js";

/** Candidate Chrome binaries, in priority order, when no override is given. */
export const DEFAULT_CHROME_CANDIDATES: readonly string[] = Object.freeze([
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
]);

/** Default launch budget for Chrome to print its DevTools endpoint. */
export const DEFAULT_CHROME_LAUNCH_TIMEOUT_MS = 20_000;

/**
 * Default per-CDP-command budget.
 *
 * This is deliberately short: a single CDP call that hangs (for example a
 * screenshot waiting on a wedged compositor) must fail fast with
 * `NATIVE_CDP_TIMEOUT` instead of silently consuming the whole render budget.
 * Callers that legitimately need longer per-command work should pass an
 * explicit `commandTimeoutMs`.
 */
export const DEFAULT_CDP_COMMAND_TIMEOUT_MS = 30_000;

/**
 * Opt-out flag for the default software-raster CSS/compositor posture.
 *
 * CPU-only Linux render servers have no hardware GPU. Leaving Chrome's GPU
 * process in the loop then routes every tab through a shared SwiftShader
 * compositor, which serialises `Page.captureScreenshot` across tabs and can
 * stall for seconds per frame. `--disable-gpu` forces the deterministic
 * software compositor instead, so concurrent tabs no longer contend for one
 * GPU process. GPU-capable hosts can disable this with `disableGpu: false`.
 */
export const NATIVE_CHROME_SOFTWARE_GPU_ARG = "--disable-gpu";

/**
 * Chromium flags that make a render deterministic and completely offline.
 *
 * `--proxy-server=http://127.0.0.1:0` sends every network request to a dead
 * port; `--proxy-bypass-list=<-loopback>` removes the implicit loopback bypass
 * so loopback is covered too. The remaining flags disable Chrome-initiated
 * background traffic and pin font/color rendering.
 */
export const NATIVE_CHROME_ARGS: readonly string[] = Object.freeze([
  "--headless=new",
  "--remote-debugging-port=0",
  "--proxy-server=http://127.0.0.1:0",
  "--proxy-bypass-list=<-loopback>",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-background-networking",
  "--disable-gpu-sandbox",
  // Keep the deterministic software COMPOSITOR (`--disable-gpu`) while still
  // allowing the production host's WebGL2 components (`vcg.material.*`,
  // `vcg.sdf.*`, ...) to acquire SwiftShader-backed contexts. Without this,
  // `canvas.getContext("webgl2")` returns null and a `vcg.*` layer fails closed.
  "--enable-unsafe-swiftshader",
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--font-render-hinting=none",
  "--force-color-profile=srgb",
  "--disable-dev-shm-usage",
  "--disable-extensions",
  "--disable-sync",
  "--disable-default-apps",
  "--disable-component-update",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--metrics-recording-only",
  "--mute-audio",
  "--hide-scrollbars",
]);

/** True when `path` exists and is executable. */
function isExecutable(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the Chrome binary to launch.
 *
 * Order: explicit argument, `MOTION_CHROME_BIN`, `CHROME_BIN`, then the
 * well-known Linux locations. Returns `null` when nothing is executable.
 */
export function resolveChromeBinary(explicit?: string): string | null {
  const candidates = [
    explicit,
    process.env["MOTION_CHROME_BIN"],
    process.env["CHROME_BIN"],
    ...DEFAULT_CHROME_CANDIDATES,
  ];
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate.length > 0 && isExecutable(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** Options for {@link launchCdpBrowser}. */
export interface CdpLaunchOptions {
  /** Explicit Chrome binary path; otherwise resolved as above. */
  readonly chromeBinary?: string;
  /** Parent directory for the throwaway profile; defaults to `os.tmpdir()`. */
  readonly baseDir?: string;
  /** Chrome launch budget; defaults to 20 s. */
  readonly launchTimeoutMs?: number;
  /** Per-command budget; defaults to 30 s; a hung call fails with NATIVE_CDP_TIMEOUT. */
  readonly commandTimeoutMs?: number;
  /**
   * Force the software compositor with `--disable-gpu`; defaults to `true`.
   * Set `false` on hosts with a real hardware GPU to let Chrome use it.
   */
  readonly disableGpu?: boolean;
  /** Extra flags appended after the deterministic base set. */
  readonly extraArgs?: readonly string[];
  /** Environment overrides for the Chrome process. */
  readonly env?: NodeJS.ProcessEnv;
}

/** A single attached page target. */
export interface CdpPage {
  readonly sessionId: string;
  readonly targetId: string;
  /** Apply an exact device viewport (deviceScaleFactor 1, no mobile emulation). */
  setViewport(width: number, height: number): Promise<void>;
  /** Replace the document and wait until the host harness has mounted. */
  setContent(html: string): Promise<void>;
  /** Evaluate an expression in the page and return its by-value result. */
  evaluate<T = unknown>(
    expression: string,
    options?: { readonly awaitPromise?: boolean },
  ): Promise<T>;
  /** Capture the current viewport as PNG bytes. */
  captureScreenshotPng(): Promise<Uint8Array>;
  /** Close this target. */
  close(): Promise<void>;
}

/** A launched Chrome browser with a CDP connection. */
export interface CdpBrowser {
  /** Create a new page target. */
  createPage(): Promise<CdpPage>;
  /** Open targets, in creation order. */
  readonly pages: readonly CdpPage[];
  /** Close all targets, the connection, the process tree and the profile dir. */
  dispose(): Promise<NativeTempCleanupReport>;
}

interface CdpErrorPayload {
  readonly code: number;
  readonly message: string;
  readonly data?: string;
}

interface CdpResponse {
  readonly id?: number;
  readonly result?: unknown;
  readonly error?: CdpErrorPayload;
  readonly sessionId?: string;
  readonly method?: string;
}

/** Best-effort `unref` for a timer whose static type may be `number` or `Timeout`. */
function unrefTimer(timer: unknown): void {
  const candidate = timer as { unref?: () => void };
  candidate.unref?.();
}

/** Convert a WebSocket `message` payload to text. */
function messageText(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  }
  return String(data);
}

/** One JSON-RPC request/response channel over a CDP browser WebSocket. */
class CdpConnection {
  private readonly socket: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (value: unknown) => void;
      readonly reject: (error: unknown) => void;
      readonly timer: NodeJS.Timeout;
      readonly method: string;
    }
  >();
  private closed = false;

  private constructor(
    socket: WebSocket,
    private readonly commandTimeoutMs: number,
  ) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      this.handleMessage(messageText((event as MessageEvent).data));
    });
    socket.addEventListener("close", () => {
      this.failAll("CDP WebSocket closed");
    });
    socket.addEventListener("error", () => {
      this.failAll("CDP WebSocket error");
    });
  }

  static async connect(url: string, commandTimeoutMs: number): Promise<CdpConnection> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new NativeRendererError("NATIVE_CDP_TIMEOUT", "timed out connecting to CDP")),
        commandTimeoutMs,
      );
      socket.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      socket.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(
            new NativeRendererError("NATIVE_CDP_PROTOCOL_ERROR", "failed to open CDP WebSocket"),
          );
        },
        { once: true },
      );
    });
    return new CdpConnection(socket, commandTimeoutMs);
  }

  send<T>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.closed) {
      return Promise.reject(
        new NativeRendererError(
          "NATIVE_CDP_PROTOCOL_ERROR",
          `CDP connection is closed (${method})`,
        ),
      );
    }
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new NativeRendererError("NATIVE_CDP_TIMEOUT", `CDP command timed out: ${method}`, {
            cause: undefined,
          }),
        );
      }, this.commandTimeoutMs);
      unrefTimer(timer);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
        method,
      });
      try {
        this.socket.send(
          JSON.stringify({
            id,
            method,
            params,
            ...(sessionId === undefined ? {} : { sessionId }),
          }),
        );
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(
          new NativeRendererError("NATIVE_CDP_PROTOCOL_ERROR", `failed to send CDP ${method}`, {
            cause: error,
          }),
        );
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.failAll("CDP connection closed");
    try {
      this.socket.close();
    } catch {
      // Already closing; nothing else to release.
    }
  }

  private handleMessage(text: string): void {
    let message: CdpResponse;
    try {
      message = JSON.parse(text) as CdpResponse;
    } catch {
      return;
    }
    // Events (no id) are ignored: desired state is polled/read explicitly.
    if (typeof message.id !== "number") return;
    const request = this.pending.get(message.id);
    if (request === undefined) return;
    this.pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error !== undefined) {
      request.reject(
        new NativeRendererError(
          "NATIVE_CDP_PROTOCOL_ERROR",
          `CDP ${request.method} failed (${message.error.code}): ${message.error.message}${
            message.error.data === undefined ? "" : ` — ${message.error.data}`
          }`,
        ),
      );
      return;
    }
    request.resolve(message.result);
  }

  private failAll(message: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const [id, request] of this.pending) {
      clearTimeout(request.timer);
      request.reject(new NativeRendererError("NATIVE_CDP_PROTOCOL_ERROR", message));
      this.pending.delete(id);
    }
  }
}

/** Wait for a child process to exit; returns false on timeout. */
function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve(false);
    }, timeoutMs);
    unrefTimer(timer);
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once("exit", onExit);
  });
}

class CdpPageImpl implements CdpPage {
  private frameId: string | undefined;
  private closed = false;

  constructor(
    private readonly connection: CdpConnection,
    readonly sessionId: string,
    readonly targetId: string,
  ) {}

  private async ensureFrameId(): Promise<string> {
    if (this.frameId !== undefined) return this.frameId;
    const tree = await this.connection.send<{ frameTree?: { frame?: { id?: string } } }>(
      "Page.getFrameTree",
      {},
      this.sessionId,
    );
    const id = tree.frameTree?.frame?.id;
    if (id === undefined) {
      throw new NativeRendererError("NATIVE_CDP_PROTOCOL_ERROR", "CDP page has no main frame id");
    }
    this.frameId = id;
    return id;
  }

  async setViewport(width: number, height: number): Promise<void> {
    await this.connection.send(
      "Emulation.setDeviceMetricsOverride",
      {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
        screenWidth: width,
        screenHeight: height,
      },
      this.sessionId,
    );
  }

  async setContent(html: string): Promise<void> {
    const frameId = await this.ensureFrameId();
    await this.connection.send("Page.setDocumentContent", { frameId, html }, this.sessionId);
    await this.waitForHostReady();
  }

  private async waitForHostReady(): Promise<void> {
    const deadline = Date.now() + DEFAULT_CDP_COMMAND_TIMEOUT_MS;
    let lastError = "host harness did not become ready";
    while (Date.now() < deadline) {
      try {
        const ready = await this.evaluate<boolean>(
          "typeof globalThis.__VM_SEEK_FRAME__ === 'function' && globalThis.__VM_HOST_READY__ === true",
        );
        if (ready === true) return;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new NativeRendererError(
      "NATIVE_READINESS_FAILED",
      `native host harness did not become ready: ${lastError}`,
    );
  }

  async evaluate<T = unknown>(
    expression: string,
    options: { readonly awaitPromise?: boolean } = {},
  ): Promise<T> {
    const response = await this.connection.send<{
      result?: { value?: unknown };
      exceptionDetails?: {
        text?: string;
        exception?: { description?: string };
      };
    }>(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise: options.awaitPromise ?? false,
        returnByValue: true,
        userGesture: false,
      },
      this.sessionId,
    );
    if (response.exceptionDetails !== undefined) {
      throw new NativeRendererError(
        "NATIVE_READINESS_FAILED",
        `page evaluation failed: ${
          response.exceptionDetails.exception?.description ??
          response.exceptionDetails.text ??
          "unknown exception"
        }`,
      );
    }
    return response.result?.value as T;
  }

  async captureScreenshotPng(): Promise<Uint8Array> {
    const response = await this.connection.send<{ data?: string }>(
      "Page.captureScreenshot",
      { format: "png", fromSurface: true, captureBeyondViewport: false },
      this.sessionId,
    );
    if (response.data === undefined || response.data.length === 0) {
      throw new NativeRendererError(
        "NATIVE_CAPTURE_FAILED",
        "CDP returned an empty screenshot payload",
      );
    }
    const buffer = Buffer.from(response.data, "base64");
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
  }
}

class CdpBrowserImpl implements CdpBrowser {
  readonly pages: CdpPageImpl[] = [];
  private disposed = false;

  constructor(
    private readonly connection: CdpConnection,
    private readonly child: ChildProcess,
    private readonly userDataDir: string,
  ) {}

  /**
   * Create a blank page target in its own headless window.
   *
   * In `--headless=new`, `Target.createTarget` without `newWindow` puts every
   * worker tab into the *same* browser window. All tabs then share one window
   * compositor, so `Page.captureScreenshot({ fromSurface: true })` on a
   * background tab queues behind foreground paints and can stall for seconds
   * per frame. Requesting `newWindow: true` gives each worker its own headless
   * window and compositor, which is what makes concurrent capture independent.
   *
   * `newWindow` is an experimental CDP parameter and a few Chrome builds reject
   * it. On a protocol rejection we fall back to the legacy shared-window path
   * (slower, still correct); a command *timeout* is rethrown because it means
   * the browser itself is unresponsive and a retry would just burn another
   * full budget.
   */
  private async createBlankTarget(): Promise<string> {
    try {
      const created = await this.connection.send<{ targetId?: string }>("Target.createTarget", {
        url: "about:blank",
        newWindow: true,
      });
      if (created.targetId !== undefined) return created.targetId;
    } catch (error) {
      if (error instanceof NativeRendererError && error.code === "NATIVE_CDP_TIMEOUT") {
        throw error;
      }
      // `newWindow` unsupported: fall through to the shared-window path.
    }
    const created = await this.connection.send<{ targetId?: string }>("Target.createTarget", {
      url: "about:blank",
    });
    const targetId = created.targetId;
    if (targetId === undefined) {
      throw new NativeRendererError(
        "NATIVE_CDP_PROTOCOL_ERROR",
        "Target.createTarget returned no id",
      );
    }
    return targetId;
  }

  async createPage(): Promise<CdpPage> {
    const targetId = await this.createBlankTarget();
    const attached = await this.connection.send<{ sessionId?: string }>("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const sessionId = attached.sessionId;
    if (sessionId === undefined) {
      throw new NativeRendererError(
        "NATIVE_CDP_PROTOCOL_ERROR",
        "Target.attachToTarget returned no session id",
      );
    }
    const page = new CdpPageImpl(this.connection, sessionId, targetId);
    await this.connection.send("Page.enable", {}, sessionId);
    await this.connection.send("Runtime.enable", {}, sessionId);
    // Keep every worker tab active: background renderers may pause style/paint
    // work, which would make concurrent capture non-deterministic.
    await this.connection
      .send("Page.setWebLifecycleState", { state: "active" }, sessionId)
      .catch(() => undefined);
    await this.connection
      .send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId)
      .catch(() => undefined);
    this.pages.push(page);
    return page;
  }

  async dispose(): Promise<NativeTempCleanupReport> {
    if (this.disposed) {
      return { removed: [], failed: [], complete: true };
    }
    this.disposed = true;
    for (const page of this.pages) {
      await this.connection
        .send("Target.closeTarget", { targetId: page.targetId })
        .catch(() => undefined);
      await page.close();
    }
    this.connection.close();

    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill("SIGTERM");
      const exited = await waitForExit(this.child, 3_000);
      if (!exited) {
        this.child.kill("SIGKILL");
        await waitForExit(this.child, 3_000);
      }
    }
    try {
      this.child.stderr?.destroy();
    } catch {
      // Stream already gone.
    }
    return removeTempDir(this.userDataDir);
  }
}

/**
 * Launch Chrome and connect to its browser-level CDP endpoint.
 *
 * The browser owns exactly one temp profile directory, which {@link CdpBrowser.dispose}
 * removes after killing the process tree.
 */
export async function launchCdpBrowser(options: CdpLaunchOptions = {}): Promise<CdpBrowser> {
  const binary = resolveChromeBinary(options.chromeBinary);
  if (binary === null) {
    throw new NativeRendererError(
      "NATIVE_CHROME_NOT_FOUND",
      `no executable Chrome binary found (checked MOTION_CHROME_BIN, CHROME_BIN, ${DEFAULT_CHROME_CANDIDATES.join(", ")})`,
    );
  }
  const launchTimeoutMs = options.launchTimeoutMs ?? DEFAULT_CHROME_LAUNCH_TIMEOUT_MS;
  const commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_CDP_COMMAND_TIMEOUT_MS;
  const baseDir = options.baseDir ?? tmpdir();
  const userDataDir = await mkdtemp(join(baseDir, `${NATIVE_TEMP_PREFIX}chrome-`));

  const args = [
    ...NATIVE_CHROME_ARGS,
    ...((options.disableGpu ?? true) ? [NATIVE_CHROME_SOFTWARE_GPU_ARG] : []),
    `--user-data-dir=${userDataDir}`,
    ...(options.extraArgs ?? []),
    "about:blank",
  ];

  let child: ChildProcess;
  try {
    child = spawn(binary, args, {
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, ...(options.env ?? {}) },
    });
  } catch (error) {
    await removeTempDir(userDataDir);
    throw new NativeRendererError(
      "NATIVE_CHROME_LAUNCH_FAILED",
      `failed to spawn Chrome: ${binary}`,
      {
        cause: error,
      },
    );
  }

  const stderrTail: string[] = [];
  try {
    const debuggerUrl = await waitForDebuggerUrl(child, stderrTail, launchTimeoutMs);
    const connection = await CdpConnection.connect(debuggerUrl, commandTimeoutMs);
    return new CdpBrowserImpl(connection, child, userDataDir);
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await waitForExit(child, 3_000);
    }
    try {
      child.stderr?.destroy();
    } catch {
      // Stream already gone.
    }
    await removeTempDir(userDataDir);
    if (error instanceof NativeRendererError) throw error;
    throw new NativeRendererError(
      "NATIVE_CHROME_LAUNCH_FAILED",
      `Chrome failed to launch: ${error instanceof Error ? error.message : String(error)}\n${stderrTail.join("\n")}`,
      { cause: error },
    );
  }
}

/** Wait for Chrome's `DevTools listening on ws://…` line on stderr. */
function waitForDebuggerUrl(
  child: ChildProcess,
  stderrTail: string[],
  timeoutMs: number,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error, url?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stderr?.off("data", onData);
      child.off("exit", onExit);
      child.off("error", onError);
      if (error !== undefined) reject(error);
      else resolve(url as string);
    };
    const timer = setTimeout(() => {
      finish(
        new NativeRendererError(
          "NATIVE_CHROME_LAUNCH_FAILED",
          `Chrome did not print a DevTools endpoint within ${timeoutMs} ms\n${stderrTail.join("\n")}`,
        ),
      );
    }, timeoutMs);
    unrefTimer(timer);
    const onData = (chunk: Buffer | string): void => {
      const text = chunk.toString();
      for (const line of text.split(/\r?\n/)) {
        if (line.length === 0) continue;
        stderrTail.push(line);
        if (stderrTail.length > 64) stderrTail.shift();
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(line);
        if (match?.[1] !== undefined) {
          finish(undefined, match[1]);
          return;
        }
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      finish(
        new NativeRendererError(
          "NATIVE_CHROME_LAUNCH_FAILED",
          `Chrome exited before publishing a DevTools endpoint (code ${String(code)}, signal ${String(signal)})\n${stderrTail.join("\n")}`,
        ),
      );
    };
    const onError = (error: Error): void => {
      finish(
        new NativeRendererError(
          "NATIVE_CHROME_LAUNCH_FAILED",
          `Chrome process error: ${error.message}`,
          {
            cause: error,
          },
        ),
      );
    };
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
  });
}
