// N10-02-e2e-happy-path-test — the assembled-process entry for the E2E suite.
//
// Authority:
//   - docs/construction/N10-integration-closure/N10-02-e2e-happy-path-test.md
//     §6.1/§6.2 (a repo-root `e2e/` suite that starts the N10-01-assembled
//     `apps/mcp-server` process and drives it over real JSON-RPC).
//   - docs/construction/VM-FACTORY-001/FP51-validation-honesty.md §6 item 4 /
//     §10 test 10 (the story runs the PRODUCTION defaults: the real Remotion
//     host, the real kinocut export and the real artifact probe — no harness, no
//     spec-copying probe).
//
// FP51 item 4: the runtime is constructed with ONLY the workspace bootstrap
// parameters. The composition root therefore takes its production-default branch
// (no injected adapter, render step, export invoker, artifact probe, effect-module
// or preview seam), so it assembles the real Remotion host, the real kinocut
// export and the real artifact probe. The story assertions read the real published
// MP4, never a value copied out of the expected spec.
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { createMcpServerRuntime, serveStdioJsonRpc } from "../../apps/mcp-server/src/index.ts";

const TOOLCHAIN_VERSION = "e2e-n10-02-toolchain";
const PROJECT_SEED = 7;
// A tiny deterministic composition: 640x360 @30fps, a single 30-frame shot.
const COMPOSITION = { width: 640, height: 360, fps: 30, durationInFrames: 30 };

function log(message: string): void {
  process.stderr.write(`[n10-02-bootstrap] ${message}\n`);
}

const dataDir = process.env["MOTION_MCP_DATA_DIR"];
if (dataDir === undefined || dataDir.length === 0) {
  log("fatal: MOTION_MCP_DATA_DIR is required");
  process.exit(2);
}
const projectId = process.env["MOTION_MCP_PROJECT_ID"] ?? "n10-02-e2e";

const renderDir = join(dataDir, "render");
const outputDir = join(dataDir, "artifacts");
mkdirSync(renderDir, { recursive: true });
mkdirSync(outputDir, { recursive: true });

const runtime = await createMcpServerRuntime({
  dataDir,
  dbPath: join(dataDir, "store.sqlite"),
  projectId,
  projectComposition: COMPOSITION,
  projectSeed: PROJECT_SEED,
  outputDirectory: outputDir,
  toolchainVersion: TOOLCHAIN_VERSION,
  now: () => 0,
});

const server = serveStdioJsonRpc({ dispatcher: runtime.dispatcher });

let shuttingDown = false;
const shutdown = async (reason: string): Promise<void> => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  log(`shutting down (${reason})`);
  server.stop();
  await runtime.close();
  process.exit(0);
};

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

log(`listening on stdio (project=${runtime.projectId}, tools=${runtime.status().toolCount})`);
process.stderr.write("READY\n");

await server.closed;
await shutdown("stdio-closed");
