// FP30-untrusted-ingest-isolation — unit tests (registry closure, params /
// manifest I-12, the branded call context, and the no-gate negative).
// No sandbox process is spawned here; the real-sandbox fixtures live under
// test/fp30/isolation.integration.test.ts.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { assertIsolated, isCallContext } from "./call-context.js";
import { mintCallContext } from "./call-context.js";
import { IsolationError } from "./errors.js";
import { assertSandboxOutcome } from "./outcome.js";
import { validateRuntimeRoots } from "./runtime-roots.js";
import type { SandboxManifest } from "./schema.js";
import {
  createIsolationRegistry,
  renderArgv,
  ARG_SLOT_INPUT_DIR,
  ARG_SLOT_OUTPUT_DIR,
} from "./registry.js";
import {
  assertJobParams,
  assertPlainData,
  parseSandboxManifest,
  DEFAULT_MAX_PARAMS_BYTES,
} from "./schema.js";

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof IsolationError) return error.code;
    throw error;
  }
  throw new Error("expected IsolationError");
}

describe("isolation registry (closed, typed launchers)", () => {
  it("rejects a duplicate kind and an empty kind", () => {
    expect(() =>
      createIsolationRegistry([
        { kind: "a", command: "x.exe", argTemplate: [], outputKinds: ["data"] },
        { kind: "a", command: "y.exe", argTemplate: [], outputKinds: ["data"] },
      ]),
    ).toThrow(IsolationError);
    expect(() =>
      createIsolationRegistry([
        { kind: "", command: "x.exe", argTemplate: [], outputKinds: ["data"] },
      ]),
    ).toThrow(IsolationError);
  });

  it("substitutes only the two recognized argument slots", () => {
    const argv = renderArgv(
      ["clean", ARG_SLOT_OUTPUT_DIR, ARG_SLOT_INPUT_DIR, "{unknown}"],
      "C:\\in",
      "C:\\out",
    );
    expect(argv).toEqual(["clean", "C:\\out", "C:\\in", "{unknown}"]);
  });

  it("reports registered kinds", () => {
    const registry = createIsolationRegistry([
      { kind: "fp30.clean", command: "p.exe", argTemplate: [], outputKinds: ["data"] },
    ]);
    expect(registry.kinds).toEqual(["fp30.clean"]);
    expect(registry.get("fp30.clean")?.command).toBe("p.exe");
    expect(registry.get("nope")).toBeUndefined();
  });
});

describe("params / manifest deserialization (I-12)", () => {
  it("accepts plain JSON params and rejects non-plain data", () => {
    assertJobParams({ mode: "clean" }, () => undefined);
    expect(codeOf(() => assertJobParams({ __proto__: { x: 1 } }, () => undefined))).toBe(
      "ISOLATION_INVALID_JOB",
    );
    expect(codeOf(() => assertJobParams({ fn: () => 1 }, () => undefined))).toBe(
      "ISOLATION_INVALID_JOB",
    );
    expect(codeOf(() => assertJobParams([1, 2], () => undefined))).toBe("ISOLATION_INVALID_JOB");
  });

  it("caps params bytes and depth", () => {
    expect(
      codeOf(() =>
        assertJobParams({ big: "x".repeat(DEFAULT_MAX_PARAMS_BYTES + 1) }, () => undefined),
      ),
    ).toBe("ISOLATION_INVALID_JOB");
    let deep: unknown = {};
    for (let i = 0; i < 20; i += 1) deep = { n: deep };
    expect(codeOf(() => assertPlainData(deep, "$", 0, 12))).toBe("ISOLATION_INVALID_JOB");
  });

  it("parses a closed, sentinel-terminated manifest and ignores unknown keys", () => {
    const manifest = parseSandboxManifest(
      "AC_SID=S-1-15-2-1\nCHILD_PID=123\nCHILD_EXIT=0\nTIMED_OUT=0\nMEMORY_LIMIT=0\nUNKNOWN=x\nMANIFEST_END=1\n",
    );
    expect(manifest.acSid).toBe("S-1-15-2-1");
    expect(manifest.childPid).toBe(123);
    expect(manifest.childExit).toBe(0);
    expect(manifest.timedOut).toBe(false);
    expect(manifest.memoryLimit).toBe(false);
    expect(manifest.complete).toBe(true);
  });

  it("flags a timed-out and memory-limited manifest", () => {
    const manifest = parseSandboxManifest(
      "CHILD_EXIT=13\nTIMED_OUT=0\nMEMORY_LIMIT=1\nMANIFEST_END=1\n",
    );
    expect(manifest.memoryLimit).toBe(true);
  });

  // FP30-FIX-02 §6 item 2 / §10 item 1 — the closed, unforgeable parse.
  it("rejects the audit's forged-success manifest and every other malformed shape", () => {
    // The audit finding: an honest failing manifest followed by forged success
    // lines used to win. The sentinel closes the record, so a trailing line is a
    // manifest error and a duplicate key is too.
    expect(
      codeOf(() =>
        parseSandboxManifest(
          "CHILD_EXIT=9\nTIMED_OUT=0\nMEMORY_LIMIT=0\nMANIFEST_END=1\nCHILD_EXIT=0\nTIMED_OUT=0\nMEMORY_LIMIT=0\n",
        ),
      ),
    ).toBe("ISOLATION_MANIFEST_INVALID");
    expect(codeOf(() => parseSandboxManifest("CHILD_EXIT=0\nCHILD_EXIT=0\nMANIFEST_END=1\n"))).toBe(
      "ISOLATION_MANIFEST_INVALID",
    );
    expect(codeOf(() => parseSandboxManifest("CHILD_EXIT=abc\nMANIFEST_END=1\n"))).toBe(
      "ISOLATION_MANIFEST_INVALID",
    );
    expect(codeOf(() => parseSandboxManifest("CHILD_EXIT=0\nTIMED_OUT=0\nMEMORY_LIMIT=0\n"))).toBe(
      "ISOLATION_MANIFEST_INVALID",
    );
    expect(codeOf(() => parseSandboxManifest("CHILD_EXIT=0\nMANIFEST_END=1\nCHILD_EXIT=0\n"))).toBe(
      "ISOLATION_MANIFEST_INVALID",
    );
    expect(codeOf(() => parseSandboxManifest(""))).toBe("ISOLATION_MANIFEST_INVALID");
    expect(codeOf(() => parseSandboxManifest("TIMED_OUT=2\nMANIFEST_END=1\n"))).toBe(
      "ISOLATION_MANIFEST_INVALID",
    );
    // A non-zero pad on CHILD_EXIT is not canonical.
    expect(codeOf(() => parseSandboxManifest("CHILD_EXIT=00\nMANIFEST_END=1\n"))).toBe(
      "ISOLATION_MANIFEST_INVALID",
    );
  });
});

// FP30-FIX-02 §6 item 1 / §10 item 2 — the pure post-spawn decision table.
describe("assertSandboxOutcome (fail-closed decision table)", () => {
  const okManifest = (over: Partial<SandboxManifest> = {}): SandboxManifest => ({
    acSid: "S-1-15-2-1",
    childPid: 1,
    childExit: 0,
    timedOut: false,
    memoryLimit: false,
    mechanismError: null,
    complete: true,
    peakJobMemoryBytes: 1,
    peakProcessMemoryBytes: 1,
    ...over,
  });
  const decide = (input: Parameters<typeof assertSandboxOutcome>[0]): string => {
    try {
      assertSandboxOutcome(input);
    } catch (error) {
      if (error instanceof IsolationError) return error.code;
      throw error;
    }
    return "ACCEPTED";
  };

  it("accepts only helper 0 with a complete manifest, CHILD_EXIT=0 and both flags 0", () => {
    expect(
      decide({ status: 0, spawnError: null, manifest: okManifest(), manifestError: null }),
    ).toBe("ACCEPTED");
  });

  it("rejects a spawn error, a crashing helper and an unparsed manifest", () => {
    expect(
      decide({ status: null, spawnError: "ENOENT", manifest: null, manifestError: null }),
    ).toBe("ISOLATION_REQUIRED");
    expect(decide({ status: null, spawnError: null, manifest: null, manifestError: "empty" })).toBe(
      "ISOLATION_REQUIRED",
    );
    expect(
      decide({
        status: 3221225477,
        spawnError: null,
        manifest: null,
        manifestError: "empty stdout",
      }),
    ).toBe("ISOLATION_REQUIRED");
    expect(
      decide({ status: 0, spawnError: null, manifest: null, manifestError: "no sentinel" }),
    ).toBe("ISOLATION_MANIFEST_INVALID");
    expect(decide({ status: 0, spawnError: null, manifest: null, manifestError: null })).toBe(
      "ISOLATION_MANIFEST_INVALID",
    );
  });

  it("classifies a mechanism error, limits, job failure and a missing CHILD_EXIT", () => {
    expect(
      decide({
        status: 0,
        spawnError: null,
        manifest: okManifest({ mechanismError: "boom" }),
        manifestError: null,
      }),
    ).toBe("ISOLATION_REQUIRED");
    expect(
      decide({
        status: 0,
        spawnError: null,
        manifest: okManifest({ timedOut: true }),
        manifestError: null,
      }),
    ).toBe("SANDBOX_LIMIT");
    expect(
      decide({
        status: 0,
        spawnError: null,
        manifest: okManifest({ memoryLimit: true }),
        manifestError: null,
      }),
    ).toBe("SANDBOX_LIMIT");
    expect(
      decide({
        status: 0,
        spawnError: null,
        manifest: okManifest({ childExit: 7 }),
        manifestError: null,
      }),
    ).toBe("ISOLATION_JOB_FAILED");
    expect(
      decide({
        status: 0,
        spawnError: null,
        manifest: okManifest({ childExit: null }),
        manifestError: null,
      }),
    ).toBe("ISOLATION_MANIFEST_INVALID");
  });
});

describe("host-configured decoder runtime roots (FP30-FIX-01)", () => {
  let base: string;
  let staging: string;
  let good: string;

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), "motion-fp30fix-roots-"));
    staging = join(base, "staging");
    good = join(base, "decoder-runtime");
    mkdirSync(staging);
    mkdirSync(good);
    writeFileSync(join(good, "pyvenv.cfg"), "home = C:\\Python312\n");
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it("defaults to an empty list (identical to pre-fix behavior)", () => {
    expect(validateRuntimeRoots(undefined, { stagingRoot: staging })).toEqual([]);
    expect(validateRuntimeRoots([], { stagingRoot: staging })).toEqual([]);
  });

  it("accepts a real, non-system directory and returns it absolute", () => {
    expect(validateRuntimeRoots([good], { stagingRoot: staging })).toEqual([good]);
  });

  it("refuses a relative path, a missing path, and a file", () => {
    expect(codeOf(() => validateRuntimeRoots(["relative\\dir"], { stagingRoot: staging }))).toBe(
      "ISOLATION_RUNTIME_ROOT_INVALID",
    );
    expect(codeOf(() => validateRuntimeRoots([join(base, "nope")], { stagingRoot: staging }))).toBe(
      "ISOLATION_RUNTIME_ROOT_INVALID",
    );
    const file = join(good, "pyvenv.cfg");
    expect(codeOf(() => validateRuntimeRoots([file], { stagingRoot: staging }))).toBe(
      "ISOLATION_RUNTIME_ROOT_INVALID",
    );
  });

  it("refuses a volume root and a system directory", () => {
    expect(codeOf(() => validateRuntimeRoots(["C:\\"], { stagingRoot: staging }))).toBe(
      "ISOLATION_RUNTIME_ROOT_INVALID",
    );
    const systemRoot = process.env["SystemRoot"] ?? "C:\\Windows";
    expect(codeOf(() => validateRuntimeRoots([systemRoot], { stagingRoot: staging }))).toBe(
      "ISOLATION_RUNTIME_ROOT_INVALID",
    );
  });

  it("refuses a root that overlaps the sandbox staging tree", () => {
    expect(codeOf(() => validateRuntimeRoots([staging], { stagingRoot: staging }))).toBe(
      "ISOLATION_RUNTIME_ROOT_INVALID",
    );
    expect(codeOf(() => validateRuntimeRoots([base], { stagingRoot: staging }))).toBe(
      "ISOLATION_RUNTIME_ROOT_INVALID",
    );
  });

  it("refuses a symbolic link / junction entry", () => {
    const link = join(base, "linked-runtime");
    try {
      symlinkSync(good, link, "junction");
    } catch {
      return; // creating links needs a privilege this host may not grant
    }
    expect(codeOf(() => validateRuntimeRoots([link], { stagingRoot: staging }))).toBe(
      "ISOLATION_RUNTIME_ROOT_INVALID",
    );
  });

  it("refuses more roots than the ceiling", () => {
    const many = Array.from({ length: 20 }, () => good);
    expect(codeOf(() => validateRuntimeRoots(many, { stagingRoot: staging, maxRoots: 3 }))).toBe(
      "ISOLATION_RUNTIME_ROOT_INVALID",
    );
  });
});

describe("branded call context (assertIsolated)", () => {
  it("throws ISOLATION_REQUIRED for a missing or forged context (no-gate negative)", () => {
    expect(codeOf(() => assertIsolated(undefined))).toBe("ISOLATION_REQUIRED");
    expect(codeOf(() => assertIsolated(null))).toBe("ISOLATION_REQUIRED");
    expect(codeOf(() => assertIsolated({}))).toBe("ISOLATION_REQUIRED");
    expect(codeOf(() => assertIsolated({ hostId: "x", jobId: "y" }))).toBe("ISOLATION_REQUIRED");
  });

  it("accepts a minted context and identifies it", () => {
    const context = mintCallContext("proj:isolation", "fp30.clean");
    expect(isCallContext(context)).toBe(true);
    expect(() => assertIsolated(context)).not.toThrow();
    expect(context.hostId).toBe("proj:isolation");
  });
});
