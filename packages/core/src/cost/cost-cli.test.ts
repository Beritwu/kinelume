// FP31-cost-events-paid-governance — local CLI approval channel evidence.
//
// ACR-FACTORY-FP31-001 §6.4: v1's only approver is the local human operator and
// FP31 must implement and prove the local CLI approval channel. This suite
// drives the command surface in-process, then spawns the real `main.ts` process
// with the workspace TypeScript loader to prove the channel is runnable from a
// terminal (not just an internal function).
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";

import { createCostGovernanceApi, runCostCli, type CostGovernanceApi } from "./index.js";

const here = dirname(fileURLToPath(import.meta.url));
const MAIN_ENTRY = resolve(here, "cli", "main.ts");
const REGISTER_LOADER = pathToFileURL(resolve(here, "cli", "register-loader.mjs")).href;

const PROJECT_ID = "proj-fp31-cli";

let tempDir: string;
let connection: ProjectStoreConnection;
let api: CostGovernanceApi;
let dbPath: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp31-cli-"));
  dbPath = join(tempDir, "store.sqlite");
  connection = openProjectStore(dbPath);
  runMigrations(connection);
  connection.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(PROJECT_ID, "0.1", "{}", 42);
  api = createCostGovernanceApi({ connection });
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

async function estimate(): Promise<string> {
  const result = await api.estimatePaidRequest({
    projectId: PROJECT_ID,
    logicalPaidOperationId: "op-cli",
    provider: "provider-a",
    model: "model-a",
    requestPayload: { prompt: "cli" },
    credentialAlias: "alias-main",
    priceSource: {
      kind: "PRICE_TABLE_SNAPSHOT",
      pricingVersionOrDate: "2026-10-01",
      unitPrice: { currency: "USD", micros: 100_000 },
      quantity: 1,
      sourceReference: "price-table:snapshot-2026-10-01",
    },
  });
  return result.estimateId;
}

describe("FP31 local CLI approval channel (in-process)", () => {
  it("approve writes a local_cli human approval for exactly one estimate", async () => {
    const estimateId = await estimate();
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await runCostCli(
      [
        "approve",
        "--db",
        dbPath,
        "--estimate",
        estimateId,
        "--max-micros",
        "100000",
        "--currency",
        "USD",
        "--operator",
        "operator-bob",
      ],
      {
        connection,
        io: { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) },
      },
    );
    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout.join("\n")).toContain("approved");

    const row = connection.db
      .prepare("SELECT * FROM approval WHERE estimate_id = ?")
      .get(estimateId) as unknown as {
      approver_kind: string;
      channel: string;
      approver_ref: string;
      approved_max_micros: number;
    };
    expect(row.channel).toBe("local_cli");
    expect(row.approver_kind).toBe("local_human_operator");
    expect(row.approver_ref).toBe("operator-bob");
    expect(row.approved_max_micros).toBe(100_000);
  });

  it("refuses an unknown estimate with exit code 1 and writes nothing", async () => {
    const stderr: string[] = [];
    const exitCode = await runCostCli(
      ["approve", "--db", dbPath, "--estimate", "nope", "--max-micros", "1", "--currency", "USD"],
      { connection, io: { stdout: () => undefined, stderr: (line) => stderr.push(line) } },
    );
    expect(exitCode).toBe(1);
    expect(stderr.join("\n")).toContain("refused [estimate_missing]");
    expect(connection.db.prepare("SELECT COUNT(*) AS count FROM approval").get()).toEqual({
      count: 0,
    });
  });

  it("usage errors exit with code 2", async () => {
    const stderr: string[] = [];
    const exitCode = await runCostCli(["approve", "--db", dbPath, "--estimate", "e"], {
      connection,
      io: { stdout: () => undefined, stderr: (line) => stderr.push(line) },
    });
    expect(exitCode).toBe(2);
    expect(stderr.join("\n")).toContain("missing required");
  });

  it("budget set and budget show round-trip", async () => {
    const stdout: string[] = [];
    const exitCode = await runCostCli(
      [
        "budget",
        "set",
        "--db",
        dbPath,
        "--project",
        PROJECT_ID,
        "--amount-micros",
        "250000",
        "--currency",
        "USD",
      ],
      { connection, io: { stdout: (line) => stdout.push(line), stderr: () => undefined } },
    );
    expect(exitCode).toBe(0);
    expect(stdout.join("\n")).toContain("USD 0.250000");

    stdout.length = 0;
    const showExit = await runCostCli(["budget", "show", "--db", dbPath, "--project", PROJECT_ID], {
      connection,
      io: { stdout: (line) => stdout.push(line), stderr: () => undefined },
    });
    expect(showExit).toBe(0);
    expect(stdout.join("\n")).toContain('"budgetMicros": 250000');
  });
});

describe("FP31 local CLI approval channel (spawned process)", () => {
  // Spawning two Node processes is slow under a loaded full-suite run.
  it(
    "the real main.ts process sets a budget and approves an estimate",
    { timeout: 60_000 },
    async () => {
      const estimateId = await estimate();

      const setBudget = spawnSync(
        process.execPath,
        [
          "--experimental-transform-types",
          "--import",
          REGISTER_LOADER,
          MAIN_ENTRY,
          "budget",
          "set",
          "--db",
          dbPath,
          "--project",
          PROJECT_ID,
          "--amount-micros",
          "250000",
          "--currency",
          "USD",
        ],
        { encoding: "utf8", timeout: 60_000 },
      );
      expect(setBudget.status).toBe(0);
      expect(setBudget.stdout).toContain("budget");

      const approve = spawnSync(
        process.execPath,
        [
          "--experimental-transform-types",
          "--import",
          REGISTER_LOADER,
          MAIN_ENTRY,
          "approve",
          "--db",
          dbPath,
          "--estimate",
          estimateId,
          "--max-micros",
          "100000",
          "--currency",
          "USD",
          "--operator",
          "cli-process-operator",
        ],
        { encoding: "utf8", timeout: 60_000 },
      );
      expect(approve.status).toBe(0);
      expect(approve.stdout).toContain("approved");

      // The spawned process wrote a real approval row through the Core writer.
      connection.close();
      connection = openProjectStore(dbPath);
      const row = connection.db
        .prepare("SELECT approver_ref, channel FROM approval WHERE estimate_id = ?")
        .get(estimateId) as unknown as { approver_ref: string; channel: string };
      expect(row.approver_ref).toBe("cli-process-operator");
      expect(row.channel).toBe("local_cli");

      const show = spawnSync(
        process.execPath,
        [
          "--experimental-transform-types",
          "--import",
          REGISTER_LOADER,
          MAIN_ENTRY,
          "budget",
          "show",
          "--db",
          dbPath,
          "--project",
          PROJECT_ID,
        ],
        { encoding: "utf8", timeout: 60_000 },
      );
      expect(show.status).toBe(0);
      expect(show.stdout).toContain('"budgetMicros": 250000');
    },
  );
});
