// N05-04 §10 tests — resource quota triple defense (I-4).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ExportError } from "./errors.js";
import { runBoundedProcess } from "./quota.js";
import { isProcessAlive } from "../test/helpers/process-alive.js";

const NODE = process.execPath;
const BIG_STDOUT = ["-e", "process.stdout.write('x'.repeat(4096))"] as const;
const HANG = ["-e", "setTimeout(() => {}, 60000)"] as const;

describe("runBoundedProcess", () => {
  it("captures stdout and a zero exit code", async () => {
    const result = await runBoundedProcess(NODE, ["-e", "process.stdout.write('hello')"], {
      timeoutMs: 20_000,
      maxStdoutBytes: 1024,
      maxStderrBytes: 1024,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("hello");
    expect(result.timedOut).toBe(false);
    expect(result.stdoutBytes).toBe(5);
  });

  it("kills the process tree when the stdout byte ceiling is exceeded", async () => {
    const promise = runBoundedProcess(NODE, [...BIG_STDOUT], {
      timeoutMs: 20_000,
      maxStdoutBytes: 64,
      maxStderrBytes: 1024,
    });
    await expect(promise).rejects.toMatchObject({ code: "KINOCUT_OUTPUT_LIMIT" });
  });

  it("reports timedOut after the wall-clock budget, and does not hang", async () => {
    const result = await runBoundedProcess(NODE, [...HANG], {
      timeoutMs: 400,
      maxStdoutBytes: 1024,
      maxStderrBytes: 1024,
    });
    expect(result.timedOut).toBe(true);
  });

  it("rejects with KINOCUT_FAILED when the executable does not exist", async () => {
    const promise = runBoundedProcess("definitely-not-a-real-kino-binary", [], {
      timeoutMs: 5_000,
      maxStdoutBytes: 1024,
      maxStderrBytes: 1024,
    });
    await expect(promise).rejects.toBeInstanceOf(ExportError);
    await expect(promise).rejects.toMatchObject({ code: "KINOCUT_FAILED" });
  });

  it("kills the whole process tree on timeout, leaving no orphaned grandchild", async () => {
    const dir = mkdtempSync(join(tmpdir(), "n05-04-orphan-"));
    const pidFile = join(dir, "grandchild.pid");
    // The child spawns a grandchild and records its PID, then both hang. A
    // timeout must tear down the entire tree (I-4), not just the direct child.
    const script = [
      'const { spawn } = require("node:child_process");',
      'const fs = require("node:fs");',
      'const gc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
      "fs.writeFileSync(process.argv[1], String(gc.pid));",
      "setInterval(() => {}, 1000);",
    ].join("\n");

    try {
      const result = await runBoundedProcess(NODE, ["-e", script, pidFile], {
        timeoutMs: 800,
        maxStdoutBytes: 1024,
        maxStderrBytes: 1024,
      });
      expect(result.timedOut).toBe(true);

      const grandchildPid = Number(readFileSync(pidFile, "utf8").trim());
      expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);

      const deadline = Date.now() + 10_000;
      while (isProcessAlive(grandchildPid) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(isProcessAlive(grandchildPid)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
