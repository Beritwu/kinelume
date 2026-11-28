// FP30-untrusted-ingest-isolation �?integration evidence (ACR-FACTORY-FP30-001 §6;
// node document §10).
//
// Boundary negatives (always run, no sandbox process): unknown kind, non-CAS
// input, the no-opt-out negative (a nonexistent helper fails closed, never runs
// unisolated), the forged call-context negative, input re-validation, and the
// output symlink refusal.
//
// Real-sandbox fixtures (gated behind ISOLATION_E2E=1, run alone per the run
// prompt real-stack discipline): the clean fixture (output CAS hash matches the
// expected value), the network payload (contained), the memory bomb (SANDBOX_LIMIT),
// the wall-clock breach (SANDBOX_LIMIT, no residual children), and the
// write-outside-output negative (denied).
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  ingestAsset,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  CLEAN_LAUNCHER_KIND,
  IsolationError,
  assertIsolated,
  createCleanLauncher,
  createIsolationHost,
  createIsolationRegistry,
  ingestSandboxOutputs,
  revalidateInput,
  type IsolationErrorCode,
  type IsolationLimits,
} from "../../src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const NATIVE_DIR = join(HERE, "..", "..", "native");
const CSC = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
const E2E = process.env["ISOLATION_E2E"] === "1";

const PROJECT_ID = "proj-fp30";
const APP_CONTAINER_NAME = "motion.fp30.integration";

let tempDir: string;
let casRoot: string;
let sourceDir: string;
let stagingRoot: string;
let buildDir: string;
let connection: ProjectStoreConnection;
let helperPath: string;
let probePath: string;
let stubHelperPath: string;
// FP30-FIX-01: a host-configured decoder runtime root (granted RX) and a user
// directory that is NOT granted (to prove reads outside every grant are denied).
let runtimeRootDir: string;
let secretDir: string;
let secretFile: string;

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(8 + 4 + 4 + 4 + 4 + 4 + 12);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  dv.setUint32(16, width, false);
  dv.setUint32(20, height, false);
  bytes.set([0x49, 0x45, 0x4e, 0x44], 33);
  return bytes;
}

function codeOf(fn: () => unknown): IsolationErrorCode {
  try {
    fn();
  } catch (error) {
    if (error instanceof IsolationError) return error.code;
    throw error;
  }
  throw new Error("expected IsolationError");
}

function compileNative(): void {
  if (process.platform !== "win32") throw new Error("the sandbox helper is Windows-only");
  if (!existsSync(CSC)) throw new Error(`csc.exe not found at ${CSC}`);
  for (const [src, out] of [
    ["SandboxHelper.cs", "SandboxHelper.exe"],
    ["ProbeProgram.cs", "ProbeProgram.exe"],
    ["SandboxStub.cs", "SandboxStub.exe"],
  ] as const) {
    const result = spawnSync(
      CSC,
      ["/nologo", "/target:exe", `/out:${join(buildDir, out)}`, join(NATIVE_DIR, src)],
      {
        encoding: "utf8",
      },
    );
    if (result.status !== 0) throw new Error(`failed to compile ${src}: ${result.stderr}`);
  }
  helperPath = join(buildDir, "SandboxHelper.exe");
  probePath = join(buildDir, "ProbeProgram.exe");
  stubHelperPath = join(buildDir, "SandboxStub.exe");
}

const LIMITS: IsolationLimits = {
  maxMemoryBytes: 64 * 1024 * 1024,
  maxProcessCount: 8,
  maxWallClockMs: 30_000,
  maxOutputBytes: 1024 * 1024,
  maxOutputFiles: 64,
};

function hostWith(overrides: Partial<Parameters<typeof createIsolationHost>[0]> = {}) {
  const clean = createCleanLauncher(probePath ?? "unused-probe.exe");
  const registry = createIsolationRegistry([clean]);
  return createIsolationHost({
    registry,
    projectId: PROJECT_ID,
    connection,
    casRoot,
    sandboxHelperPath: helperPath ?? "unused-helper.exe",
    appContainerName: APP_CONTAINER_NAME,
    stagingRoot,
    ...overrides,
  });
}

function writeSource(name: string, bytes: Uint8Array): string {
  const path = join(sourceDir, name);
  writeFileSync(path, bytes);
  return path;
}

function ingestPng(refName: string): string {
  const admitted = ingestAsset(
    connection,
    casRoot,
    { projectId: PROJECT_ID, source: writeSource(refName, png(16, 16)), declaredKind: "image" },
    { allowedSourceRoots: [sourceDir] },
  );
  return admitted.ref;
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp30-"));
  casRoot = join(tempDir, "cas");
  sourceDir = join(tempDir, "sources");
  stagingRoot = join(tempDir, "staging");
  buildDir = join(tempDir, "build");
  mkdirSync(sourceDir);
  mkdirSync(stagingRoot);
  mkdirSync(buildDir);
  runtimeRootDir = join(tempDir, "decoder-runtime");
  secretDir = join(tempDir, "not-granted");
  mkdirSync(runtimeRootDir);
  mkdirSync(secretDir);
  writeFileSync(join(runtimeRootDir, "marker.png"), png(16, 16));
  secretFile = join(secretDir, "secret.png");
  writeFileSync(secretFile, png(16, 16));
  connection = openProjectStore(join(tempDir, "main.sqlite"));
  runMigrations(connection);
  connection.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(PROJECT_ID, "0.1", "{}", 42);
  expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(15);
  expect(MIGRATIONS.length).toBeGreaterThan(0);
  if (E2E) compileNative();
});

afterAll(() => {
  try {
    connection.close();
  } catch {
    // already closed
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("isolation boundary negatives (no sandbox process)", () => {
  it("rejects an unknown job kind with ISOLATION_UNKNOWN_KIND", () => {
    const host = hostWith();
    expect(codeOf(() => host.runIsolated({ kind: "not-registered", params: {} }, [], LIMITS))).toBe(
      "ISOLATION_UNKNOWN_KIND",
    );
  });

  it("rejects a non-CAS input with ISOLATION_INVALID_JOB", () => {
    const host = hostWith();
    expect(
      codeOf(() =>
        host.runIsolated({ kind: CLEAN_LAUNCHER_KIND, params: {} }, ["not-a-ref"], LIMITS),
      ),
    ).toBe("ISOLATION_INVALID_JOB");
  });

  it("fails closed with ISOLATION_REQUIRED when the helper is missing (no unisolated fallback, I-14)", () => {
    // sandboxHelperPath points at a path that does not exist: the gate must refuse
    // to run unisolated rather than silently degrade.
    const host = hostWith({ sandboxHelperPath: join(tempDir, "does-not-exist.exe") });
    expect(
      codeOf(() => host.runIsolated({ kind: CLEAN_LAUNCHER_KIND, params: {} }, [], LIMITS)),
    ).toBe("ISOLATION_REQUIRED");
  });

  it("rejects a forged call context (dependent entry without the gate)", () => {
    // The dependent entry point calls assertIsolated before consuming output.
    const consume = (context: unknown): void => assertIsolated(context);
    expect(codeOf(() => consume({ hostId: "x", jobId: "y" }))).toBe("ISOLATION_REQUIRED");
    expect(codeOf(() => consume(undefined))).toBe("ISOLATION_REQUIRED");
  });

  it("re-validates an executable payload at the boundary (I-10, independent of hash)", () => {
    const path = join(tempDir, "fake-png.bin");
    writeFileSync(
      path,
      Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00]),
    );
    expect(codeOf(() => revalidateInput(path, 1024 * 1024))).toBe("ISOLATION_INVALID_JOB");
  });

  it("rejects a symlinked output through the FP28 ingest path policy (I-3)", () => {
    const outputDir = join(tempDir, "symlink-out");
    const outside = join(tempDir, "outside-dir");
    mkdirSync(outputDir);
    mkdirSync(outside);
    writeFileSync(join(outside, "real.txt"), "x");
    let linkSupported = true;
    try {
      symlinkSync(outside, join(outputDir, "link"), "junction");
    } catch {
      linkSupported = false;
    }
    if (!linkSupported) return;
    expect(
      codeOf(() =>
        ingestSandboxOutputs(connection, casRoot, PROJECT_ID, outputDir, "data", 1024 * 1024, 64),
      ),
    ).toBe("ISOLATION_OUTPUT_INVALID");
  });
});

describe.skipIf(!E2E)("real sandbox fixtures (ISOLATION_E2E=1)", () => {
  it("clean fixture: output CAS hash equals the expected digest", () => {
    const ref = ingestPng("clean.png");
    const host = hostWith();
    const result = host.runIsolated({ kind: CLEAN_LAUNCHER_KIND, params: {} }, [ref], LIMITS);
    // The clean launcher is an identity copy: its output bytes equal the input, so
    // the returned CAS ref equals the input's content address.
    expect(result.outputs).toHaveLength(1);
    expect(result.outputs[0]).toBe(ref);
    expect(() => assertIsolated(result.callContext)).not.toThrow();
  });

  it("contains the network payload (no bytes leave the host)", () => {
    const netLauncher = createIsolationRegistry([
      {
        kind: "fp30.net",
        command: probePath,
        argTemplate: ["net", "{outputDir}"],
        outputKinds: ["data"],
      },
    ]);
    const netHost = hostWith({ registry: netLauncher });
    const result = netHost.runIsolated({ kind: "fp30.net", params: {} }, [], LIMITS);
    // Network is denied, so the payload wrote no escape marker and the output
    // directory is empty: containment, nothing leaves the host.
    expect(result.outputs).toHaveLength(0);
  });

  it("kills a memory bomb and reports SANDBOX_LIMIT", () => {
    const host = hostWith({
      registry: createIsolationRegistry([
        {
          kind: "fp30.alloc",
          command: probePath,
          argTemplate: ["alloc", "{outputDir}"],
          outputKinds: ["data"],
        },
      ]),
    });
    expect(codeOf(() => host.runIsolated({ kind: "fp30.alloc", params: {} }, [], LIMITS))).toBe(
      "SANDBOX_LIMIT",
    );
  });

  it("kills a wall-clock breach, reports SANDBOX_LIMIT, and leaves no residual children", () => {
    const host = hostWith({
      registry: createIsolationRegistry([
        {
          kind: "fp30.spawn",
          command: probePath,
          argTemplate: ["spawn", "{outputDir}"],
          outputKinds: ["data"],
        },
      ]),
    });
    const limits: IsolationLimits = { ...LIMITS, maxWallClockMs: 2000 };
    expect(codeOf(() => host.runIsolated({ kind: "fp30.spawn", params: {} }, [], limits))).toBe(
      "SANDBOX_LIMIT",
    );
    // The spawned grandchild (ping.exe) must be gone (tree termination).
    const probe = execFileSync("tasklist", ["/FI", "IMAGENAME eq ping.exe", "/NH"], {
      encoding: "utf8",
    });
    expect(probe.includes("ping.exe")).toBe(false);
  });

  it("denies a write outside the output directory", () => {
    const host = hostWith({
      registry: createIsolationRegistry([
        {
          kind: "fp30.writeescape",
          command: probePath,
          argTemplate: ["writeescape", "{outputDir}"],
          outputKinds: ["data"],
        },
      ]),
    });
    const result = host.runIsolated({ kind: "fp30.writeescape", params: {} }, [], LIMITS);
    // The write outside the output directory was denied, so the payload wrote no
    // escape marker and the output directory is empty.
    expect(result.outputs).toHaveLength(0);
  });
});

describe.skipIf(!E2E)(
  "real sandbox with a host-configured decoder runtime root (FP30-FIX-01)",
  () => {
    const withRoot = (registry: ReturnType<typeof createIsolationRegistry>) =>
      hostWith({ registry, runtimeRoots: [runtimeRootDir] });

    it("keeps the clean fixture working with runtimeRoots configured", () => {
      const ref = ingestPng("clean-roots.png");
      const result = hostWith({ runtimeRoots: [runtimeRootDir] }).runIsolated(
        { kind: CLEAN_LAUNCHER_KIND, params: {} },
        [ref],
        LIMITS,
      );
      expect(result.outputs).toEqual([ref]);
    });

    it("grants read+execute on the runtime root but never write", () => {
      const host = withRoot(
        createIsolationRegistry([
          {
            kind: "fp30.rootwrite",
            command: probePath,
            argTemplate: ["rootwrite", "{outputDir}", runtimeRootDir],
            outputKinds: ["data"],
          },
        ]),
      );
      const result = host.runIsolated({ kind: "fp30.rootwrite", params: {} }, [], LIMITS);
      // The write into the granted runtime root was denied: no marker was written.
      expect(result.outputs).toHaveLength(0);
      expect(existsSync(join(runtimeRootDir, "fp30-root-escape.txt"))).toBe(false);
    });

    it("reads a file inside the granted runtime root", () => {
      const host = withRoot(
        createIsolationRegistry([
          {
            kind: "fp30.rootread",
            command: probePath,
            argTemplate: ["readfile", "{outputDir}", join(runtimeRootDir, "marker.png")],
            outputKinds: ["image"],
          },
        ]),
      );
      const result = host.runIsolated({ kind: "fp30.rootread", params: {} }, [], LIMITS);
      expect(result.outputs).toHaveLength(1);
    });

    it("denies reading a user file outside every grant", () => {
      const host = withRoot(
        createIsolationRegistry([
          {
            kind: "fp30.secretread",
            command: probePath,
            argTemplate: ["readfile", "{outputDir}", secretFile],
            outputKinds: ["image"],
          },
        ]),
      );
      const result = host.runIsolated({ kind: "fp30.secretread", params: {} }, [], LIMITS);
      // The user file is outside every runtime root, so the read was denied.
      expect(result.outputs).toHaveLength(0);
    });

    it("still contains the network, the memory bomb and the wall-clock breach", () => {
      const net = withRoot(
        createIsolationRegistry([
          {
            kind: "fp30.net2",
            command: probePath,
            argTemplate: ["net", "{outputDir}"],
            outputKinds: ["data"],
          },
        ]),
      );
      expect(net.runIsolated({ kind: "fp30.net2", params: {} }, [], LIMITS).outputs).toHaveLength(
        0,
      );

      const alloc = withRoot(
        createIsolationRegistry([
          {
            kind: "fp30.alloc2",
            command: probePath,
            argTemplate: ["alloc", "{outputDir}"],
            outputKinds: ["data"],
          },
        ]),
      );
      expect(codeOf(() => alloc.runIsolated({ kind: "fp30.alloc2", params: {} }, [], LIMITS))).toBe(
        "SANDBOX_LIMIT",
      );

      const spawn = withRoot(
        createIsolationRegistry([
          {
            kind: "fp30.spawn2",
            command: probePath,
            argTemplate: ["spawn", "{outputDir}"],
            outputKinds: ["data"],
          },
        ]),
      );
      expect(
        codeOf(() =>
          spawn.runIsolated({ kind: "fp30.spawn2", params: {} }, [], {
            ...LIMITS,
            maxWallClockMs: 2000,
          }),
        ),
      ).toBe("SANDBOX_LIMIT");
    });
  },
);

// FP30-FIX-02 §10 item 6 — real-sandbox hardening fixtures.
describe.skipIf(!E2E)("FP30-FIX-02 sandbox hardening (ISOLATION_E2E=1)", () => {
  const registryFor = (kind: string, template: string[], command: string = probePath) =>
    createIsolationRegistry([{ kind, command, argTemplate: template, outputKinds: ["image"] }]);

  const noPing = (): void => {
    const probe = execFileSync("tasklist", ["/FI", "IMAGENAME eq ping.exe", "/NH"], {
      encoding: "utf8",
    });
    expect(probe.includes("ping.exe")).toBe(false);
  };

  it("(6a) a helper that exits 0 with empty output ingests nothing (ISOLATION_MANIFEST_INVALID)", () => {
    const host = hostWith({ sandboxHelperPath: stubHelperPath });
    expect(
      codeOf(() => host.runIsolated({ kind: CLEAN_LAUNCHER_KIND, params: {} }, [], LIMITS)),
    ).toBe("ISOLATION_MANIFEST_INVALID");
  });

  it("(6a) a payload that cannot launch fails closed with ISOLATION_REQUIRED and ingests nothing", () => {
    const host = hostWith({
      registry: registryFor(
        "fp30.nopayload",
        ["clean", "{outputDir}", "{inputDir}"],
        join(tempDir, "does-not-exist.exe"),
      ),
    });
    expect(codeOf(() => host.runIsolated({ kind: "fp30.nopayload", params: {} }, [], LIMITS))).toBe(
      "ISOLATION_REQUIRED",
    );
  });

  it("(6a) the raw helper given a bad argument prints MECHANISM_ERROR and no manifest", () => {
    const inDir = join(tempDir, "h-in");
    const outDir = join(tempDir, "h-out");
    mkdirSync(inDir, { recursive: true });
    mkdirSync(outDir, { recursive: true });
    const r = spawnSync(
      helperPath,
      [
        "run",
        APP_CONTAINER_NAME,
        "64",
        "8",
        "30000",
        inDir,
        outDir,
        "--root",
        join(tempDir, "no-such-root"),
        probePath,
        "clean",
        outDir,
        inDir,
      ],
      { encoding: "utf8" },
    );
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain("MECHANISM_ERROR=");
    expect(r.stdout).not.toContain("MANIFEST_END=1");
  });

  it("(6b) a payload that forges manifest lines cannot corrupt the manifest", () => {
    const host = hostWith({ registry: registryFor("fp30.forge", ["forge", "{outputDir}"]) });
    const result = host.runIsolated({ kind: "fp30.forge", params: {} }, [], LIMITS);
    // The forged stdout lines went to NUL, so the helper's own manifest parsed
    // cleanly and the marker output was ingested (never a manifest error).
    expect(result.outputs).toHaveLength(1);
    noPing();
  });

  it("(6c) a runaway grandchild is terminated before ingestion and no job process survives", () => {
    const host = hostWith({ registry: registryFor("fp30.detach", ["detach", "{outputDir}"]) });
    const result = host.runIsolated({ kind: "fp30.detach", params: {} }, [], LIMITS);
    expect(result.outputs).toHaveLength(1);
    noPing();
  });

  it("(6d) several processes below the per-process cap whose sum exceeds the job cap fail with SANDBOX_LIMIT", () => {
    const host = hostWith({
      registry: registryFor("fp30.multihog", ["multihog", "{outputDir}", "3", "100"]),
    });
    const limits: IsolationLimits = {
      maxMemoryBytes: 160 * 1024 * 1024, // per-process cap ABOVE each hog's share
      maxJobMemoryBytes: 256 * 1024 * 1024, // whole-job cap BELOW the summed 4 x 100 MB
      maxProcessCount: 8,
      maxWallClockMs: 20_000,
      maxOutputBytes: 1024 * 1024,
      maxOutputFiles: 64,
    };
    expect(codeOf(() => host.runIsolated({ kind: "fp30.multihog", params: {} }, [], limits))).toBe(
      "SANDBOX_LIMIT",
    );
  }, 60_000);

  it("(10.5) round-trips the helper's command-line quoting through the real child argv", () => {
    const inDir = join(tempDir, "q-in");
    const outDir = join(tempDir, "q-out");
    mkdirSync(inDir, { recursive: true });
    mkdirSync(outDir, { recursive: true });
    const tricky = ["a b", 'he said "hi"', "trail\\"];
    const r = spawnSync(
      helperPath,
      [
        "run",
        APP_CONTAINER_NAME,
        "64",
        "8",
        "30000",
        inDir,
        outDir,
        probePath,
        "echo",
        outDir,
        ...tricky,
      ],
      { encoding: "utf8" },
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("MANIFEST_END=1");
    const echoed = JSON.parse(readFileSync(join(outDir, "echo.json"), "utf8")) as string[];
    expect(echoed).toEqual(tricky);
  });

  it("(10.5) rejects a non-numeric memMB with MECHANISM_ERROR on a non-zero exit", () => {
    const r = spawnSync(
      helperPath,
      [
        "run",
        APP_CONTAINER_NAME,
        "not-a-number",
        "8",
        "30000",
        tempDir,
        tempDir,
        probePath,
        "clean",
      ],
      { encoding: "utf8" },
    );
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain("MECHANISM_ERROR=");
  });
});
