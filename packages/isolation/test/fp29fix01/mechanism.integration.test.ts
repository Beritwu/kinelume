// FP29-FIX-01 — mechanism evidence for ACR-FACTORY-FP29-FIX-01-001 (APPROVED
// 2026-10-24): the isolation helper and host start, bound, contain and release the
// work that grants and revokes ACLs.
//
// Real-sandbox suite (gated behind ISOLATION_E2E=1, run alone): it compiles the
// repository's SandboxHelper.cs and drives the REAL helper and the REAL icacls over
// a synthetic runtime root on D: (scratch files only, a scratch AppContainer name,
// no host directory is ever granted). There is deliberately no fake icacls: the
// root is large enough that a grant takes several seconds, so a small per-phase
// budget expires during the real operation.
//
// What it proves (ACR section 6 items 1 to 3 and 8 to 12):
//   * a killed helper leaves no running icacls (the icacls children sit in their
//     own killable Job);
//   * a grant phase over its budget fails closed with a typed ISOLATION_REQUIRED
//     reason, runs nothing and leaves no orphan;
//   * the startup sweep and dispose() revoke have their own budgets and a typed
//     reason;
//   * dispose() is idempotent after success and is never a silent success after a
//     failed revoke;
//   * a grant tagged `persistent` survives dispose() and the sweep while a
//     `temporary` grant is released (lifecycle interface constraint, item 12);
//   * budgets can be lowered by the host but never raised above 90 s (Q2).
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  LATEST_SCHEMA_VERSION,
  ingestAsset,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";

import { IsolationError } from "../../src/errors.js";
import {
  CLEAN_LAUNCHER_KIND,
  createCleanLauncher,
  createIsolationHost,
  createIsolationRegistry,
  type IsolationLimits,
} from "../../src/index.js";
import {
  ACL_DISPOSE_BUDGET_MS,
  ACL_GRANT_BUDGET_MS,
  ACL_SWEEP_BUDGET_MS,
  grantRecoveryPathFor,
  revokeRuntimeRootGrants,
} from "../../src/sandbox.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const NATIVE_DIR = join(HERE, "..", "..", "native");
const CSC = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
const E2E = process.env["ISOLATION_E2E"] === "1";
const PROJECT_ID = "proj-fp29fix01";
const FILES_IN_BIG_ROOT = 8000;
// The kill test needs a grant that outlasts the kill and two observations (about
// 18 s on a calm machine); the other tests only need it to outlast a 1 to 1.5 s budget.
const FILES_IN_KILL_ROOT = 24000;

let tempDir: string;
let casRoot: string;
let sourceDir: string;
let stagingRoot: string;
let buildDir: string;
let bigRoot: string;
let connection: ProjectStoreConnection;
let helperPath: string;
let probePath: string;
let counter = 0;

const LIMITS: IsolationLimits = {
  maxMemoryBytes: 64 * 1024 * 1024,
  maxProcessCount: 8,
  maxWallClockMs: 30_000,
  maxOutputBytes: 1024 * 1024,
  maxOutputFiles: 64,
};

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

function compileNative(): void {
  if (process.platform !== "win32") throw new Error("the sandbox helper is Windows-only");
  if (!existsSync(CSC)) throw new Error(`csc.exe not found at ${CSC}`);
  for (const [src, out] of [
    ["SandboxHelper.cs", "SandboxHelper.exe"],
    ["ProbeProgram.cs", "ProbeProgram.exe"],
  ] as const) {
    const result = spawnSync(
      CSC,
      ["/nologo", "/target:exe", `/out:${join(buildDir, out)}`, join(NATIVE_DIR, src)],
      { encoding: "utf8" },
    );
    if (result.status !== 0) throw new Error(`failed to compile ${src}: ${result.stderr}`);
  }
  helperPath = join(buildDir, "SandboxHelper.exe");
  probePath = join(buildDir, "ProbeProgram.exe");
}

/** A unique AppContainer name per test so scratch ACEs never overlap. */
function containerName(): string {
  counter += 1;
  return `motion.fp29fix01.${process.pid}.${Date.now().toString(36)}.${counter}`;
}

function makeTree(root: string, files: number): void {
  const dirs = 40;
  for (let d = 0; d < dirs; d += 1) {
    const dir = join(root, `d${d}`);
    mkdirSync(dir, { recursive: true });
    for (let f = 0; f < files / dirs; f += 1) writeFileSync(join(dir, `f${f}.txt`), "x");
  }
}

function icaclsCommandLines(): string[] {
  const out = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-CimInstance Win32_Process -Filter \"Name='icacls.exe'\" | ForEach-Object { $_.CommandLine }",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  return (out.stdout ?? "").split(/\r?\n/).filter((line) => line.trim().length > 0);
}

function icaclsFor(marker: string): string[] {
  return icaclsCommandLines().filter((line) => line.includes(marker));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** True when the directory ACL lists an AppContainer principal (S-1-15-2-...). */
function hasContainerAce(dir: string): boolean {
  const listing = spawnSync("icacls.exe", [dir], { encoding: "utf8", windowsHide: true });
  return /S-1-15-2-/i.test(listing.stdout ?? "");
}

function hostWith(
  name: string,
  overrides: Partial<Parameters<typeof createIsolationHost>[0]> = {},
): ReturnType<typeof createIsolationHost> {
  return createIsolationHost({
    registry: createIsolationRegistry([createCleanLauncher(probePath)]),
    projectId: PROJECT_ID,
    connection,
    casRoot,
    sandboxHelperPath: helperPath,
    appContainerName: name,
    stagingRoot,
    ...overrides,
  });
}

function ingestPng(refName: string): string {
  const path = join(sourceDir, refName);
  writeFileSync(path, png(16, 16));
  return ingestAsset(
    connection,
    casRoot,
    { projectId: PROJECT_ID, source: path, declaredKind: "image" },
    { allowedSourceRoots: [sourceDir] },
  ).ref;
}

function catchError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** Count the AppContainer ACEs (S-1-15-2-...) anywhere under a directory tree. */
function countContainerAces(dir: string): number {
  const listing = spawnSync("icacls.exe", [dir, "/T", "/C"], {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024,
  });
  return (listing.stdout ?? "").split(/\r?\n/).filter((line) => /S-1-15-2-/i.test(line)).length;
}

/** Remove every grant a scratch container holds on a scratch root (full budget). */
function cleanupGrants(name: string, root: string = bigRoot): void {
  revokeRuntimeRootGrants({
    helperPath,
    appContainerName: name,
    runtimeRoots: [root],
    phase: "dispose",
    budgetMs: ACL_DISPOSE_BUDGET_MS,
    recoveryRecordPath: grantRecoveryPathFor(stagingRoot, name),
  });
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp29fix01-"));
  casRoot = join(tempDir, "cas");
  sourceDir = join(tempDir, "sources");
  stagingRoot = join(tempDir, "staging");
  buildDir = join(tempDir, "build");
  bigRoot = join(tempDir, "big-runtime");
  for (const dir of [sourceDir, stagingRoot, buildDir, bigRoot]) mkdirSync(dir);
  connection = openProjectStore(join(tempDir, "main.sqlite"));
  runMigrations(connection);
  connection.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(PROJECT_ID, "0.1", "{}", 42);
  expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(15);
  if (E2E) {
    compileNative();
    makeTree(bigRoot, FILES_IN_BIG_ROOT);
  }
}, 300_000);

afterAll(() => {
  try {
    connection.close();
  } catch {
    // already closed
  }
  // The scratch trees hold tens of thousands of files; removing them takes a while.
  rmSync(tempDir, { recursive: true, force: true });
}, 300_000);

describe("budgets are host-lowerable and never raisable (Q2; no process)", () => {
  it("fixes the initial per-phase budgets at 90 s each", () => {
    expect(ACL_GRANT_BUDGET_MS).toBe(90_000);
    expect(ACL_SWEEP_BUDGET_MS).toBe(90_000);
    expect(ACL_DISPOSE_BUDGET_MS).toBe(90_000);
  });

  it("rejects a budget above 90 s with ISOLATION_INVALID_JOB (no self-raising)", () => {
    for (const key of ["grantBudgetMs", "sweepBudgetMs", "disposeBudgetMs"] as const) {
      const config = {
        registry: createIsolationRegistry([createCleanLauncher("unused-probe.exe")]),
        projectId: PROJECT_ID,
        connection,
        casRoot,
        sandboxHelperPath: "unused-helper.exe",
        appContainerName: containerName(),
        stagingRoot,
        [key]: 90_001,
      } as Parameters<typeof createIsolationHost>[0];
      const error = catchError(() => createIsolationHost(config));
      expect(error).toBeInstanceOf(IsolationError);
      expect((error as IsolationError).code).toBe("ISOLATION_INVALID_JOB");
    }
  });

  it("carries a typed reason on an IsolationError and defaults it to null", () => {
    expect(new IsolationError("ISOLATION_REQUIRED", "x").reason).toBeNull();
    expect(new IsolationError("ISOLATION_REQUIRED", "x", "ACL_GRANT_TIMEOUT").reason).toBe(
      "ACL_GRANT_TIMEOUT",
    );
  });
});

describe.skipIf(!E2E)("grant, sweep and dispose are contained, bounded and typed", () => {
  it(
    "(1) a killed helper leaves no running icacls (the icacls children are in their own Job)",
    async () => {
      const name = containerName();
      const inputDir = join(tempDir, `kill-in-${counter}`);
      const outputDir = join(tempDir, `kill-out-${counter}`);
      const killRoot = join(tempDir, "kill-runtime");
      mkdirSync(inputDir);
      mkdirSync(outputDir);
      mkdirSync(killRoot);
      makeTree(killRoot, FILES_IN_KILL_ROOT);
      // Old-compatible argv only (no new options) so the same test can run against
      // the unfixed helper: a recursive grant on the big root takes seconds.
      const child = spawn(
        helperPath,
        [
          "run",
          name,
          "64",
          "8",
          "30000",
          inputDir,
          outputDir,
          "--job-mem",
          "64",
          "--root",
          killRoot,
          probePath,
          "clean",
          outputDir,
          inputDir,
        ],
        { windowsHide: true, stdio: "ignore" },
      );
      try {
        // Wait until an icacls working on the kill root really exists.
        const marker = "kill-runtime";
        let started = false;
        for (let i = 0; i < 20 && !started; i += 1) {
          started = icaclsFor(marker).length > 0;
          if (!started) await sleep(500);
        }
        expect(started, "icacls on the kill root never started: precondition not met").toBe(true);
        child.kill("SIGKILL");
        // The real helper is gone; its icacls children must be gone too. The first
        // observation is taken at least one second after the kill (an orphan of the
        // unfixed helper keeps running for many more seconds), then once more.
        await sleep(1000);
        expect(icaclsFor(marker)).toEqual([]);
        await sleep(1500);
        expect(icaclsFor(marker)).toEqual([]);
      } finally {
        child.kill("SIGKILL");
        // Let any (unfixed-helper) orphan finish so later tests start clean.
        for (let i = 0; i < 90 && icaclsFor("kill-runtime").length > 0; i += 1) await sleep(1000);
        cleanupGrants(name, killRoot);
      }
    },
    240_000,
  );

  it(
    "(2) a grant phase over its budget fails closed: typed reason, nothing runs, no orphan, recorded",
    async () => {
      const name = containerName();
      const host = hostWith(name, { runtimeRoots: [bigRoot], grantBudgetMs: 1500 });
      const ref = ingestPng(`budget-${counter}.png`);
      const started = Date.now();
      const error = catchError(() =>
        host.runIsolated({ kind: CLEAN_LAUNCHER_KIND, params: {} }, [ref], LIMITS),
      );
      const elapsed = Date.now() - started;
      try {
        expect(error).toBeInstanceOf(IsolationError);
        expect((error as IsolationError).code).toBe("ISOLATION_REQUIRED");
        expect((error as IsolationError).reason).toBe("ACL_GRANT_TIMEOUT");
        // Bounded by the budget plus helper start and cleanup, not by the grant length.
        expect(elapsed).toBeLessThan(25_000);
        await sleep(2000);
        expect(icaclsFor("big-runtime")).toEqual([]);
        // The partial grant is recorded for the next sweep (write-ahead record).
        const record = readFileSync(grantRecoveryPathFor(stagingRoot, name), "utf8");
        expect(record).toContain("PENDING\ttemporary\t");
        expect(record).toContain(bigRoot);
      } finally {
        cleanupGrants(name);
      }
    },
    240_000,
  );

  it(
    "(3) the startup sweep has its own budget and a typed reason, and leaves no orphan",
    async () => {
      const name = containerName();
      // Establish a cached grant with the full budget.
      const first = hostWith(name, { runtimeRoots: [bigRoot] });
      const ref = ingestPng(`sweep-${counter}.png`);
      first.runIsolated({ kind: CLEAN_LAUNCHER_KIND, params: {} }, [ref], LIMITS);
      expect(hasContainerAce(bigRoot)).toBe(true);
      try {
        const started = Date.now();
        const error = catchError(() =>
          revokeRuntimeRootGrants({
            helperPath,
            appContainerName: name,
            runtimeRoots: [bigRoot],
            phase: "sweep",
            budgetMs: 500,
            recoveryRecordPath: grantRecoveryPathFor(stagingRoot, name),
          }),
        );
        expect(error).toBeInstanceOf(IsolationError);
        expect((error as IsolationError).code).toBe("ISOLATION_REQUIRED");
        expect((error as IsolationError).reason).toBe("ACL_SWEEP_TIMEOUT");
        expect(Date.now() - started).toBeLessThan(20_000);
        await sleep(2000);
        expect(icaclsFor("big-runtime")).toEqual([]);
      } finally {
        cleanupGrants(name);
      }
      expect(hasContainerAce(bigRoot)).toBe(false);
    },
    240_000,
  );

  it(
    "(4) dispose() is idempotent after success",
    () => {
      const name = containerName();
      const host = hostWith(name, { runtimeRoots: [bigRoot] });
      const ref = ingestPng(`dispose-${counter}.png`);
      host.runIsolated({ kind: CLEAN_LAUNCHER_KIND, params: {} }, [ref], LIMITS);
      expect(hasContainerAce(bigRoot)).toBe(true);
      host.dispose();
      expect(hasContainerAce(bigRoot)).toBe(false);
      expect(() => host.dispose()).not.toThrow();
      expect(hasContainerAce(bigRoot)).toBe(false);
    },
    240_000,
  );

  it(
    "(5) a failed dispose() is typed and is never a silent success on the next call",
    async () => {
      const name = containerName();
      const host = hostWith(name, { runtimeRoots: [bigRoot], disposeBudgetMs: 300 });
      const ref = ingestPng(`dispose-fail-${counter}.png`);
      host.runIsolated({ kind: CLEAN_LAUNCHER_KIND, params: {} }, [ref], LIMITS);
      try {
        const first = catchError(() => host.dispose());
        expect(first).toBeInstanceOf(IsolationError);
        expect((first as IsolationError).code).toBe("ISOLATION_REQUIRED");
        expect((first as IsolationError).reason).toBe("ACL_DISPOSE_TIMEOUT");
        await sleep(2000);
        expect(icaclsFor("big-runtime")).toEqual([]);
        // The grants may still be held, so dispose() must try again, not pretend.
        const second = catchError(() => host.dispose());
        expect(second).toBeInstanceOf(IsolationError);
        expect((second as IsolationError).reason).toBe("ACL_DISPOSE_TIMEOUT");
      } finally {
        cleanupGrants(name);
      }
    },
    240_000,
  );

  it(
    "(7) a revoke killed by its budget stays recorded and the next sweep finishes it, even with the root ACE already gone",
    () => {
      const name = containerName();
      const host = hostWith(name, { runtimeRoots: [bigRoot] });
      const ref = ingestPng(`recover-${counter}.png`);
      host.runIsolated({ kind: CLEAN_LAUNCHER_KIND, params: {} }, [ref], LIMITS);
      const granted = countContainerAces(bigRoot);
      expect(granted).toBeGreaterThan(FILES_IN_BIG_ROOT);
      try {
        // A tiny budget kills the revoke part-way: the failure is typed and recorded.
        const error = catchError(() =>
          revokeRuntimeRootGrants({
            helperPath,
            appContainerName: name,
            runtimeRoots: [bigRoot],
            phase: "dispose",
            budgetMs: 700,
            recoveryRecordPath: grantRecoveryPathFor(stagingRoot, name),
          }),
        );
        expect(error).toBeInstanceOf(IsolationError);
        expect((error as IsolationError).reason).toBe("ACL_DISPOSE_TIMEOUT");
        const partial = countContainerAces(bigRoot);
        expect(partial, "the killed revoke must leave a partial state").toBeGreaterThan(0);
        const record = readFileSync(grantRecoveryPathFor(stagingRoot, name), "utf8");
        expect(record).not.toMatch(/REVOKED\ttemporary\t[^\n]*big-runtime/);
      } finally {
        // The sweep with the full budget finishes the interrupted revoke.
        cleanupGrants(name);
      }
      expect(countContainerAces(bigRoot)).toBe(0);
    },
    300_000,
  );

  it(
    "(6) a persistent-tagged grant survives dispose() and the sweep; a temporary grant is released",
    () => {
      const persistentName = containerName();
      const persistentRoot = join(tempDir, `persistent-root-${counter}`);
      mkdirSync(persistentRoot);
      writeFileSync(join(persistentRoot, "marker.txt"), "x");
      const persistentHost = hostWith(persistentName, {
        runtimeRoots: [persistentRoot],
        runtimeRootLifetime: "persistent",
      });
      const ref = ingestPng(`persistent-${counter}.png`);
      persistentHost.runIsolated({ kind: CLEAN_LAUNCHER_KIND, params: {} }, [ref], LIMITS);
      expect(hasContainerAce(persistentRoot)).toBe(true);
      // An ordinary task's dispose() must not revoke the persistent grant.
      persistentHost.dispose();
      expect(hasContainerAce(persistentRoot)).toBe(true);
      // Nor may the startup sweep of a temporary host sharing the same container.
      revokeRuntimeRootGrants({
        helperPath,
        appContainerName: persistentName,
        runtimeRoots: [persistentRoot],
        phase: "sweep",
        budgetMs: ACL_SWEEP_BUDGET_MS,
        recoveryRecordPath: grantRecoveryPathFor(stagingRoot, persistentName),
      });
      expect(hasContainerAce(persistentRoot)).toBe(true);
      // The record says persistent.
      expect(readFileSync(grantRecoveryPathFor(stagingRoot, persistentName), "utf8")).toContain(
        "GRANTED\tpersistent\t",
      );

      // A temporary grant (the default) is released by dispose().
      const temporaryName = containerName();
      const temporaryRoot = join(tempDir, `temporary-root-${counter}`);
      mkdirSync(temporaryRoot);
      writeFileSync(join(temporaryRoot, "marker.txt"), "x");
      const temporaryHost = hostWith(temporaryName, { runtimeRoots: [temporaryRoot] });
      temporaryHost.runIsolated({ kind: CLEAN_LAUNCHER_KIND, params: {} }, [ref], LIMITS);
      expect(hasContainerAce(temporaryRoot)).toBe(true);
      temporaryHost.dispose();
      expect(hasContainerAce(temporaryRoot)).toBe(false);
      // The persistent scratch grant is removed with its scratch tree in afterAll.
    },
    240_000,
  );
});
