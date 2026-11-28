// N10-01-e2e-vertical-slice-wiring — the process entry point.
//
// Authority:
//   - docs/construction/N10-integration-closure/N10-01-e2e-vertical-slice-wiring.md
//     §6.4/§6.5 (minimal process lifecycle: startup log, graceful shutdown,
//     uncaught-exception handling; start command + env vars documented in the
//     package README for N10-02/03/04 to reuse).
//   - docs/construction/ARCHITECTURE.md §2.1 AI-03 (single JSON-RPC entry).
//
// This file only starts the composition root and binds it to stdio. It contains
// no domain logic and no second entry point.
import { createMcpServerRuntime } from "./composition/root.js";
import { serveStdioJsonRpc } from "./server/stdio.js";

function log(message: string): void {
  process.stderr.write(`[motion-mcp-server] ${message}\n`);
}

async function main(): Promise<void> {
  const runtime = await createMcpServerRuntime();
  const server = serveStdioJsonRpc({ dispatcher: runtime.dispatcher });

  log(
    `listening on stdio (project=${runtime.projectId}, tools=${runtime.status().toolCount})`,
  );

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
  process.on("uncaughtException", (error) => {
    log(`uncaught exception: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    process.exitCode = 1;
    void shutdown("uncaughtException");
  });
  process.on("unhandledRejection", (reason) => {
    log(`unhandled rejection: ${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}`);
    process.exitCode = 1;
    void shutdown("unhandledRejection");
  });

  await server.closed;
  await shutdown("stdio-closed");
}

main().catch((error: unknown) => {
  log(`fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exit(1);
});
