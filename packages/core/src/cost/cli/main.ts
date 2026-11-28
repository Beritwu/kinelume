// FP31 cost governance — local CLI process entry.
//
// The runnable form of the local operator approval channel (ACR-FACTORY-FP31-001
// §6.4). It opens the project store named by --db, applies pending migrations
// (the migrator is idempotent) and delegates to `runCostCli`. It is a local
// terminal surface: no MCP tool and no model-visible payload can invoke it.
//
// Run with the workspace TypeScript loader (see register-loader.mjs):
//   node --experimental-transform-types --import ./packages/core/src/cost/cli/register-loader.mjs \
//     ./packages/core/src/cost/cli/main.ts budget show --db <path> --project <id>
import { pathToFileURL } from "node:url";

import { openProjectStore, runMigrations } from "@motion/project-store";

import { runCostCli } from "./run.js";

function findDbPath(argv: readonly string[]): string | null {
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--db") {
      const value = argv[index + 1];
      return value !== undefined && value.trim() !== "" ? value : null;
    }
  }
  return null;
}

/** Opens the store, migrates it and executes one CLI invocation. */
export async function main(argv: readonly string[]): Promise<number> {
  const dbPath = findDbPath(argv);
  if (dbPath === null) {
    process.stderr.write("missing required --db <sqlite path>\n");
    return 2;
  }
  const connection = openProjectStore(dbPath);
  try {
    runMigrations(connection);
    return await runCostCli(argv, { connection });
  } finally {
    connection.close();
  }
}

const entry = process.argv[1];
const invokedDirectly = entry !== undefined && import.meta.url === pathToFileURL(entry).href;
if (invokedDirectly) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(`failed: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
