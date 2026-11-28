// N04-05-FIX-03 test support: process-liveness probe used by the §11.4 cleanup
// assertion.
//
// The BASE check was a substring test (`stdout.includes(String(pid))`): a live
// PID such as 4123 made 123 (and 412) look alive. `tasklistReportHasPid` parses
// the PID column of `tasklist /FO CSV /NH` exactly instead.

import { spawnSync } from "node:child_process";

/** Is `pid` a live process? (exact PID matching.) */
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
 * Accepts `tasklist /FO CSV /NH` output (one `"image","pid","session",...` row
 * per live process, or a non-CSV `INFO:` line when nothing matches) and returns
 * whether the second CSV field equals `pid` exactly. A PID that only appears as
 * a substring of another process's PID is not a match.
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
