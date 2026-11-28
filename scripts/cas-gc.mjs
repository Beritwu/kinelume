#!/usr/bin/env node
// FP53-cas-reachability-gc (ACR-SCENE-STUDIO-001 §2.3): Host-only CLI operator
// command for CAS reachability dry-run and conservative orphan Scene collection.
//
// Usage:
//   node scripts/cas-gc.mjs --db <path/to/store.sqlite> --cas-root <path/to/cas> [--collect] [--grace-days <n>] [--out <report.json>]
//
// Never exposed through MCP tools, AgentFacade, or Workbench actions.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  DEFAULT_CAS_GC_GRACE_MS,
  collectUnreachableCas,
  createCasByteStore,
  openProjectStore,
  runCasDryRun,
} from "../packages/project-store/src/index.ts";

function parseArgs(argv) {
  const opts = {
    db: "",
    casRoot: "",
    collect: false,
    graceDays: 7,
    out: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--db") {
      opts.db = argv[++i] ?? "";
    } else if (arg === "--cas-root") {
      opts.casRoot = argv[++i] ?? "";
    } else if (arg === "--collect") {
      opts.collect = true;
    } else if (arg === "--grace-days") {
      opts.graceDays = Number(argv[++i] ?? "7");
    } else if (arg === "--out") {
      opts.out = argv[++i] ?? "";
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node scripts/cas-gc.mjs --db <store.sqlite> --cas-root <casDir> [--collect] [--grace-days <n>=7] [--out <file.json>]\n",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  if (!opts.db || !opts.casRoot) {
    throw new Error("Both --db <store.sqlite> and --cas-root <casDir> are required.");
  }
  if (!Number.isFinite(opts.graceDays) || opts.graceDays < 7) {
    throw new Error("--grace-days must be a number >= 7.");
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const dbPath = resolve(opts.db);
  const casRoot = resolve(opts.casRoot);
  const graceMs = Math.max(
    DEFAULT_CAS_GC_GRACE_MS,
    Math.round(opts.graceDays * 24 * 60 * 60 * 1000),
  );

  const connection = openProjectStore(dbPath);
  try {
    const byteStore = createCasByteStore(connection, casRoot);
    const report = opts.collect
      ? await collectUnreachableCas(connection, {
          casRoot,
          readObject: (hash) => byteStore.readObject(hash),
          graceMs,
        })
      : runCasDryRun(connection, {
          casRoot,
          readObject: (hash) => byteStore.readObject(hash),
          graceMs,
        });
    const json = `${JSON.stringify(report, null, 2)}\n`;
    if (opts.out) {
      writeFileSync(resolve(opts.out), json, "utf8");
    } else {
      process.stdout.write(json);
    }
  } finally {
    connection.close();
  }
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
