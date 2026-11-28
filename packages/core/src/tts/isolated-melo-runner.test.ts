// FP34-tts-provider (phase B) — unit tests for the host runtime config and the
// FP30-isolated MeloTTS runner seam (node §10). Default-run: no real engine and no
// sandbox process; the `ISOLATION_REQUIRED` path exercises the gate's fail-closed
// launch check with a helper that cannot be started.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { IsolationError } from "@motion/isolation";
import {
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createCostGovernanceApi } from "../cost/index.js";
import { TTS_MEMORY_CEILING_BYTES, TTS_OUTPUT_FILE_NAME } from "./contract.js";
import { TtsError } from "./errors.js";
import { createFakeTtsRunner } from "./fake-runner.js";
import {
  MELO_ENGINE_ID,
  MELO_LAUNCHER_KIND,
  createIsolatedMeloRunner,
  createMeloLaunchers,
  meloLauncherParams,
  meloLauncherParamsToken,
} from "./isolated-melo-runner.js";
import type { TtsRuntimePinHashes } from "./pins.js";
import {
  MELOTTS_ROOT,
  UV_PYTHON_ROOT,
  defaultMeloRuntimeRoots,
  defaultTtsRuntimeConfig,
  meloLauncherPath,
  wallClockMsFor,
  type TtsRuntimeConfig,
} from "./runtime-config.js";
import { synthesizeNarration } from "./synthesize.js";
import type { TtsEngineInvocation } from "./contract.js";

let tempDir: string;
let connection: ProjectStoreConnection;
let casRoot: string;
let stagingRoot: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp34-runner-"));
  casRoot = join(tempDir, "cas");
  stagingRoot = join(tempDir, "staging");
  mkdirSync(stagingRoot);
  connection = openProjectStore(join(tempDir, "main.sqlite"));
  runMigrations(connection);
  connection.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run("proj-fp34-unit", "0.1", "{}", 42);
});

afterEach(() => {
  try {
    connection.close();
  } catch {
    // already closed
  }
  rmSync(tempDir, { recursive: true, force: true });
});

function config(overrides: Partial<TtsRuntimeConfig> = {}): TtsRuntimeConfig {
  return {
    ...defaultTtsRuntimeConfig({
      sandboxHelperPath: join(tempDir, "SandboxHelper.exe"),
      stagingRoot,
      appContainerName: "motion.fp34.unit",
    }),
    ...overrides,
  };
}

/** Real temp copies of the three runtime artifacts plus their host-held hashes. */
function writeRuntimePins(): {
  python: string;
  launcherPath: string;
  meloCkptPath: string;
  hashes: TtsRuntimePinHashes;
} {
  const dir = join(tempDir, "runtime-pins");
  mkdirSync(dir, { recursive: true });
  const python = join(dir, "python.exe");
  const launcherPath = join(dir, "launcher.py");
  const meloCkptPath = join(dir, "checkpoint.pth");
  writeFileSync(python, "python-bytes");
  writeFileSync(launcherPath, "launcher-bytes");
  writeFileSync(meloCkptPath, "checkpoint-bytes");
  const hash = (path: string): string =>
    createHash("sha256").update(readFileSync(path)).digest("hex");
  return {
    python,
    launcherPath,
    meloCkptPath,
    hashes: { python: hash(python), launcher: hash(launcherPath), checkpoint: hash(meloCkptPath) },
  };
}

function invocation(overrides: Partial<TtsEngineInvocation> = {}): TtsEngineInvocation {
  return {
    normalizedText: "你好",
    voiceId: "melo-zh-default",
    language: "zh",
    speed: 0.85,
    speakerId: "ZH",
    outputPath: join(tempDir, "out.wav"),
    timeoutMs: 120_000,
    maxOutputBytes: 64 * 1024 * 1024,
    ...overrides,
  };
}

describe("defaultTtsRuntimeConfig", () => {
  it("builds the host-owned pinned-install configuration", () => {
    const built = config();
    expect(built.python).toBe(`${MELOTTS_ROOT}/venv/Scripts/python.exe`);
    expect(built.launcherPath).toBe(meloLauncherPath());
    expect(built.enginePinsFile).toBe(`${MELOTTS_ROOT}/PINS.json`);
    expect(built.maxMemoryBytes).toBe(TTS_MEMORY_CEILING_BYTES);
    expect(TTS_MEMORY_CEILING_BYTES).toBe(3 * 1024 * 1024 * 1024);
    expect(built.maxOutputFiles).toBe(1);
    expect(built.device).toBe("cpu");
  });

  it("uses the REAL uv interpreter tree (never the junction) and the launcher dir as roots", () => {
    const roots = defaultMeloRuntimeRoots();
    expect(roots).toContain(UV_PYTHON_ROOT);
    expect(UV_PYTHON_ROOT).toBe(
      "C:/Users/admin/AppData/Roaming/uv/python/cpython-3.11.15-windows-x86_64-none",
    );
    // The versioned directory is the real tree; the non-versioned name is a junction.
    expect(UV_PYTHON_ROOT).toContain("cpython-3.11.15-windows-x86_64-none");
    expect(roots).toContain(`${MELOTTS_ROOT}/venv`);
    expect(roots).toContain(`${MELOTTS_ROOT}/downloads`);
    expect(roots).toContain(`${MELOTTS_ROOT}/hf-cache`);
    expect(roots).toContain(`${MELOTTS_ROOT}/nltk_data`);
    expect(roots).toContain(dirname(meloLauncherPath()));
  });

  it("rejects a missing host-supplied helper or staging root", () => {
    expect(() => defaultTtsRuntimeConfig({ sandboxHelperPath: "", stagingRoot })).toThrow(
      /sandboxHelperPath/,
    );
    expect(() =>
      defaultTtsRuntimeConfig({ sandboxHelperPath: join(tempDir, "h.exe"), stagingRoot: "" }),
    ).toThrow(/stagingRoot/);
  });

  it("derives a wall clock from text length with a base and a hard cap", () => {
    const built = config({ wallClock: { baseMs: 1000, perCharMs: 10, hardCapMs: 1500 } });
    expect(wallClockMsFor(built, "")).toBe(1000);
    expect(wallClockMsFor(built, "字".repeat(30))).toBe(1300);
    expect(wallClockMsFor(built, "字".repeat(1000))).toBe(1500);
  });
});

describe("meloLauncherParams / token", () => {
  it("is a closed shape: only host paths plus the invocation text/speed/speaker", () => {
    const built = config();
    const params = meloLauncherParams(built, invocation({ normalizedText: "大家好", speed: 0.9 }));
    expect(Object.keys(params).sort()).toEqual(
      [
        "device",
        "engineVersion",
        "hfHome",
        "meloCkptPath",
        "meloConfigPath",
        "nltkData",
        "outputName",
        "speaker",
        "speed",
        "text",
      ].sort(),
    );
    expect(params.text).toBe("大家好");
    expect(params.speed).toBe(0.9);
    expect(params.speaker).toBe("ZH");
    expect(params.outputName).toBe(TTS_OUTPUT_FILE_NAME);
    expect(params.meloCkptPath).toBe(built.meloCkptPath);
    // No invocation path can appear: the invocation's outputPath is not a param field.
    expect(JSON.stringify(params)).not.toContain("out.wav");
  });

  it("encodes the document as base64 of its UTF-8 JSON", () => {
    const built = config();
    const token = meloLauncherParamsToken(built, invocation({ normalizedText: "大家好" }));
    const decoded = JSON.parse(Buffer.from(token, "base64").toString("utf8")) as Record<
      string,
      unknown
    >;
    expect(decoded).toEqual(meloLauncherParams(built, invocation({ normalizedText: "大家好" })));
    expect(token).not.toContain('"');
  });
});

describe("createMeloLaunchers", () => {
  it("registers exactly one launcher with the launcher script and an audio output kind", () => {
    const built = config();
    const registry = createMeloLaunchers(built, "dG9rZW4=");
    expect(registry.kinds).toEqual([MELO_LAUNCHER_KIND]);
    const launcher = registry.get(MELO_LAUNCHER_KIND);
    expect(launcher?.command).toBe(built.python);
    expect(launcher?.argTemplate).toEqual([
      built.launcherPath,
      "--params-b64",
      "dG9rZW4=",
      "--output-dir",
      "{outputDir}",
    ]);
    expect(launcher?.outputKinds).toEqual(["audio"]);
  });
});

describe("createIsolatedMeloRunner", () => {
  it("describes itself without launching anything", () => {
    const runner = createIsolatedMeloRunner({
      connection,
      casRoot,
      projectId: "proj-fp34-unit",
      runtime: config(),
    });
    expect(runner.describe()).toEqual({ kind: "fp30-isolated-melo", engineId: MELO_ENGINE_ID });
  });

  it("falls back to TTS_RUNNER_UNAVAILABLE when the host grants no runtime roots", () => {
    try {
      createIsolatedMeloRunner({
        connection,
        casRoot,
        projectId: "proj-fp34-unit",
        runtime: config({ runtimeRoots: [] }),
      });
      throw new Error("expected a rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(TtsError);
      expect((error as TtsError).code).toBe("TTS_RUNNER_UNAVAILABLE");
    }
  });

  it("fails closed with ISOLATION_REQUIRED when the sandbox helper cannot launch", async () => {
    const runtimeRootDir = join(tempDir, "runtime-root");
    mkdirSync(runtimeRootDir);
    const pins = writeRuntimePins();
    const built = config({
      sandboxHelperPath: join(tempDir, "does-not-exist-helper.exe"),
      runtimeRoots: [runtimeRootDir],
      python: pins.python,
      launcherPath: pins.launcherPath,
      meloCkptPath: pins.meloCkptPath,
      runtimePinHashes: pins.hashes,
    });
    const runner = createIsolatedMeloRunner({
      connection,
      casRoot,
      projectId: "proj-fp34-unit",
      runtime: built,
    });
    try {
      await runner.run(invocation());
      throw new Error("expected a rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(IsolationError);
      expect((error as IsolationError).code).toBe("ISOLATION_REQUIRED");
    }
  });

  // FP30-FIX-02 §6 item 5(c) / §10 item 3: the runtime pins re-hashed immediately
  // before `runIsolated`; the injected host records whether it was ever reached.
  it("fails closed before host.runIsolated when the checkpoint no longer matches its pin", async () => {
    const pins = writeRuntimePins();
    const hostCalls = { count: 0 };
    const built = config({
      runtimeRoots: [join(tempDir, "unused-root")],
      python: pins.python,
      launcherPath: pins.launcherPath,
      meloCkptPath: pins.meloCkptPath,
      runtimePinHashes: { ...pins.hashes, checkpoint: "0".repeat(64) },
    });
    const runner = createIsolatedMeloRunner({
      connection,
      casRoot,
      projectId: "proj-fp34-unit",
      runtime: built,
      createHost: () => {
        hostCalls.count += 1;
        throw new Error("the host must never be built");
      },
    });
    let code = "";
    try {
      await runner.run(invocation());
    } catch (error) {
      code = error instanceof TtsError ? error.code : "OTHER";
    }
    expect(code).toBe("TTS_ENGINE_PIN_MISMATCH");
    expect(hostCalls.count).toBe(0);
  });

  it("fails closed with TTS_ENGINE_PINS_INVALID when a runtime pin entry is absent", async () => {
    const hostCalls = { count: 0 };
    const built = config({
      runtimeRoots: [join(tempDir, "unused-root")],
      enginePinsFile: join(tempDir, "absent-PINS.json"),
    });
    const runner = createIsolatedMeloRunner({
      connection,
      casRoot,
      projectId: "proj-fp34-unit",
      runtime: built,
      createHost: () => {
        hostCalls.count += 1;
        throw new Error("the host must never be built");
      },
    });
    let code = "";
    try {
      await runner.run(invocation());
    } catch (error) {
      code = error instanceof TtsError ? error.code : "OTHER";
    }
    expect(code).toBe("TTS_ENGINE_PINS_INVALID");
    expect(hostCalls.count).toBe(0);
  });
});

describe("engine pins negative (phase B)", () => {
  it("fails closed on a PINS hash mismatch before the runner is called", async () => {
    const pinsRoot = join(tempDir, "pinsmelo");
    mkdirSync(pinsRoot);
    writeFileSync(
      join(pinsRoot, "checkpoint.pth"),
      new TextEncoder().encode("phase-b pinned checkpoint"),
    );
    const pinsFile = join(tempDir, "bad-PINS.json");
    writeFileSync(
      pinsFile,
      JSON.stringify({ files: { "melo/checkpoint.pth": { sha256: "f".repeat(64) } } }),
    );
    const counter = { calls: 0 };
    const cost = createCostGovernanceApi({ connection, now: () => "2026-10-17T00:00:00.000Z" });
    let code = "";
    try {
      await synthesizeNarration(
        connection,
        casRoot,
        { text: "你好", voiceId: "melo-zh-default", language: "zh" },
        {
          runner: createFakeTtsRunner({ counter }),
          pins: { pinsFile, roots: { melo: pinsRoot } },
          cost,
          context: { projectId: "proj-fp34-unit", sessionId: "session-fp34-unit" },
          workspace: tempDir,
        },
      );
    } catch (error) {
      code = error instanceof TtsError ? error.code : "OTHER";
    }
    expect(code).toBe("TTS_ENGINE_PIN_MISMATCH");
    expect(counter.calls).toBe(0);
  });
});
