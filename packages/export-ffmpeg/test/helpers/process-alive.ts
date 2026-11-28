// N09-05 §10 test support: process-liveness probe for the process-tree cleanup
// assertion (I-4). Mirrors the N04-05-FIX-03 helper, but is local to this package
// so the resource-quota test can confirm no orphaned grandchild survives a kill.

import { spawnSync } from "node:child_process";

/** Is `pid` a live process? (exact PID matching, no substring false positives.) */
export function isProcessAlive(pid: number): boolean {
  if (process.platform === "win32") {
    const result = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], {
      encoding: "utf8",
    });
    const stdout = typeof result.stdout === "string" ? result.stdout : "";
    return tasklistReportHasPid(stdout, pid);
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Pure parser behind {@link isProcessAlive}; exposed for regression tests.
 *
 * Accepts `tasklist /FO CSV /NH` output and returns whether the second CSV field
 * equals `pid` exactly, so a PID that only appears as a substring of another
 * process's PID is not a match.
 */
export function tasklistReportHasPid(stdout: string, pid: number): boolean {
  const quotedPid = `"${pid}"`;
  for (const line of stdout.split(/\r?\n/)) {
    const cells = line.split(",");
    if (cells.length >= 2 && cells[1] === quotedPid) {
      return true;
    }
  }
  return false;
}
