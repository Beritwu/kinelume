#!/usr/bin/env node
/**
 * Live stdio JSON-RPC smoke probe for `@motion/mcp-server`.
 *
 * Spawns `apps/mcp-server/src/main.ts` with an isolated temporary
 * `MOTION_MCP_DATA_DIR`, drives a full MCP stdio handshake:
 *   1. `initialize`
 *   2. `notifications/initialized`
 *   3. `ping`
 *   4. `tools/list` (verifies frozen 9-tool model-visible surface)
 *   5. `shutdown`
 * and asserts zero non-JSON pollution on stdout.
 *
 * Flags:
 *   --json   Emit machine-readable JSON result
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const EXPECTED_TOOL_COUNT = 9;

async function runSmoke() {
  const startedAt = Date.now();
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "svgvideo-mcp-smoke-"));

  const child = spawn(
    process.execPath,
    [
      "--experimental-transform-types",
      "--import",
      "./e2e/repair-path/register-ts-loader.mjs",
      "apps/mcp-server/src/main.ts",
    ],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        MOTION_MCP_DATA_DIR: tempDataDir,
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );

  const pending = new Map();
  const nonJsonStdoutLines = [];
  let stderrText = "";
  let stdoutBuffer = "";

  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk.toString("utf8");
    let idx = stdoutBuffer.indexOf("\n");
    while (idx !== -1) {
      const line = stdoutBuffer.slice(0, idx).trim();
      stdoutBuffer = stdoutBuffer.slice(idx + 1);
      if (line.length > 0) {
        try {
          const parsed = JSON.parse(line);
          if (parsed && (typeof parsed.id === "number" || typeof parsed.id === "string")) {
            const waiter = pending.get(parsed.id);
            if (waiter) {
              pending.delete(parsed.id);
              waiter.resolve(parsed);
            }
          }
        } catch {
          nonJsonStdoutLines.push(line);
        }
      }
      idx = stdoutBuffer.indexOf("\n");
    }
  });

  child.stderr.on("data", (chunk) => {
    stderrText += chunk.toString("utf8");
  });

  function sendRequest(id, method, params = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for JSON-RPC response id=${id} (${method})`));
      }, 15000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  function sendNotification(method, params = {}) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  try {
    const initRes = await sendRequest(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "svgvideo-dev-mcp-smoke", version: "1.0.0" },
    });
    if (initRes.error) {
      throw new Error(`initialize failed: ${JSON.stringify(initRes.error)}`);
    }

    sendNotification("notifications/initialized", {});

    const pingRes = await sendRequest(2, "ping", {});
    if (pingRes.error) {
      throw new Error(`ping failed: ${JSON.stringify(pingRes.error)}`);
    }

    const listRes = await sendRequest(3, "tools/list", {});
    if (listRes.error) {
      throw new Error(`tools/list failed: ${JSON.stringify(listRes.error)}`);
    }
    const tools = Array.isArray(listRes.result?.tools) ? listRes.result.tools : [];
    const toolNames = tools.map((t) => t.name);

    const shutdownRes = await sendRequest(4, "shutdown", {});
    if (shutdownRes.error) {
      throw new Error(`shutdown failed: ${JSON.stringify(shutdownRes.error)}`);
    }

    child.stdin.end();
    const exitCode = await new Promise((resolve) => {
      const killTimer = setTimeout(() => {
        child.kill();
        resolve(-1);
      }, 5000);
      child.once("close", (code) => {
        clearTimeout(killTimer);
        resolve(code ?? 0);
      });
    });

    if (nonJsonStdoutLines.length > 0) {
      throw new Error(
        `MCP stdout pollution detected (${nonJsonStdoutLines.length} lines): ${nonJsonStdoutLines[0]}`,
      );
    }
    if (toolNames.length !== EXPECTED_TOOL_COUNT) {
      throw new Error(
        `Expected ${EXPECTED_TOOL_COUNT} model-visible tools, got ${toolNames.length}: ${toolNames.join(", ")}`,
      );
    }
    if (exitCode !== 0) {
      throw new Error(`MCP server exited with non-zero code ${exitCode}\n${stderrText}`);
    }

    return {
      ok: true,
      elapsedMs: Date.now() - startedAt,
      protocolVersion: initRes.result?.protocolVersion,
      serverInfo: initRes.result?.serverInfo,
      toolCount: toolNames.length,
      tools: toolNames,
      cleanStdout: true,
      exitCode,
    };
  } finally {
    if (!child.killed && child.exitCode === null) {
      child.kill();
    }
    try {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race on Windows file handles
    }
  }
}

async function main() {
  const asJson = process.argv.slice(2).includes("--json");
  try {
    const result = await runSmoke();
    if (asJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        `[OK] @motion/mcp-server stdio smoke passed in ${result.elapsedMs}ms ` +
          `(protocol=${result.protocolVersion}, tools=${result.toolCount}: ${result.tools.join(", ")})\n`,
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (asJson) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
    } else {
      process.stderr.write(`[FAIL] @motion/mcp-server stdio smoke failed: ${message}\n`);
    }
    process.exit(1);
  }
}

void main();
