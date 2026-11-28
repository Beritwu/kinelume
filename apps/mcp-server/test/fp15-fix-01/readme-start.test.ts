// FP15-FIX-01 §10 item 7 (B7): the README's documented start command actually
// starts the zero-argument production server and answers `initialize` and
// `tools/list` (9 tools). The test PARSES the command out of the README, so it
// fails on the pre-fix README (which documented the broken
// `--experimental-strip-types` command) and passes on the fixed one.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(here, "..", "..", "..", "..");
const README = join(repoRoot, "apps", "mcp-server", "README.md");

/** The first fenced code block under `## Startup`. */
export function documentedStartCommand(markdown: string): string {
  const startIndex = markdown.indexOf("## Startup");
  expect(startIndex).toBeGreaterThanOrEqual(0);
  const after = markdown.slice(startIndex);
  const match = after.match(/```[^\n]*\n([\s\S]*?)```/);
  expect(match, "the README Startup section must carry a fenced command block").not.toBeNull();
  const command = (match as RegExpMatchArray)[1]!.trim().split(/\r?\n/)[0]!.trim();
  expect(command.length).toBeGreaterThan(0);
  return command;
}

interface Frame {
  readonly id?: number;
  readonly result?: { readonly tools?: readonly unknown[] };
}

describe("FP15-FIX-01 README start command", () => {
  it("starts the server and answers initialize + tools/list (9 tools)", async () => {
    const command = documentedStartCommand(readFileSync(README, "utf8"));
    const dataDir = mkdtempSync(join(tmpdir(), "fp15-fix-01-readme-"));
    const child = spawn(command, {
      cwd: repoRoot,
      env: { ...process.env, MOTION_MCP_DATA_DIR: dataDir, MOTION_MCP_PROJECT_ID: "fp15-readme" },
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);

    const waitForId2 = async (): Promise<Frame[]> => {
      const deadline = Date.now() + 60_000;
      let frames: Frame[] = [];
      while (Date.now() < deadline) {
        frames = stdout
          .split(/\r?\n/)
          .filter((line) => line.trim().length > 0)
          .map((line) => JSON.parse(line) as Frame);
        if (frames.some((frame) => frame.id === 2)) return frames;
        await new Promise((done) => setTimeout(done, 50));
      }
      throw new Error(`the documented command did not answer tools/list\n${command}\n--- stderr ---\n${stderr}`);
    };

    const frames = await waitForId2();
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "shutdown" })}\n`);
    child.stdin.end();
    await new Promise<void>((done) => child.once("exit", () => done()));
    rmSync(dataDir, { recursive: true, force: true });

    // Every STDOUT line is a JSON-RPC frame (no stray browser/Remotion output).
    const stdoutLines = stdout.split(/\r?\n/).filter((line) => line.trim().length > 0);
    expect(stdoutLines.length).toBeGreaterThanOrEqual(frames.length);
    for (const line of stdoutLines) {
      expect((JSON.parse(line) as Frame).id).toBeGreaterThanOrEqual(1);
    }
    const listed = frames.find((frame) => frame.id === 2);
    expect(listed?.result?.tools).toHaveLength(9);
    const initialized = frames.find((frame) => frame.id === 1);
    expect(initialized?.result).toBeDefined();
  }, 120_000);
});
