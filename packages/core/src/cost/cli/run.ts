// FP31 cost governance — local CLI approval channel.
//
// ACR-FACTORY-FP31-001 §6.4: in v1 the only approver is the local human
// operator; FP31 implements and proves the local CLI approval channel only, and
// a configuration file may never serve as the approval of a specific paid
// request. This command surface runs in a local terminal; it is not an MCP
// tool, exposes no model-visible payload, and `approve` is the only path that
// writes an `approval` row (through the Core single writer).
//
// Commands (all require --db <sqlite path>):
//   approve --estimate <id> --max-micros <n> --currency <CODE> [--operator <ref>]
//   budget set --project <id> --amount-micros <n> --currency <CODE>
//   budget show --project <id>
//
// Exit codes: 0 success, 1 refused / failed, 2 usage error.
import type { ProjectStoreConnection } from "@motion/project-store";

import type { CostGovernanceApi } from "../contract.js";
import { createCostGovernanceApi } from "../api.js";
import { CostGovernanceError } from "../errors.js";
import { formatMoney, type Money } from "../money.js";

export interface CostCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
}

export interface CostCliOptions {
  readonly connection: ProjectStoreConnection;
  readonly io?: CostCliIo;
  /** Default operator identity when --operator is omitted (the local OS user). */
  readonly operatorRef?: string;
}

const USAGE = [
  "usage:",
  "  approve --db <path> --estimate <id> --max-micros <n> --currency <CODE> [--operator <ref>]",
  "  budget set --db <path> --project <id> --amount-micros <n> --currency <CODE>",
  "  budget show --db <path> --project <id>",
].join("\n");

/** A malformed invocation: usage errors exit with code 2, refusals with 1. */
class CostCliUsageError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "CostCliUsageError";
  }
}

interface ParsedArgs {
  readonly positionals: readonly string[];
  readonly flags: ReadonlyMap<string, string>;
  readonly errors: readonly string[];
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string>();
  const errors: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) {
      continue;
    }
    if (token.startsWith("--")) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        errors.push(`flag ${token} requires a value`);
        continue;
      }
      flags.set(token.slice(2), value);
      index += 1;
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags, errors };
}

function requireFlag(parsed: ParsedArgs, name: string): string {
  const value = parsed.flags.get(name);
  if (value === undefined || value.trim() === "") {
    throw new CostCliUsageError(`missing required --${name}`);
  }
  return value;
}

function parseMicros(raw: string, label: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new CostCliUsageError(
      `${label} must be an integer number of micros (digits only, no decimal point), got ${JSON.stringify(raw)}.`,
    );
  }
  const micros = Number(raw);
  if (!Number.isSafeInteger(micros)) {
    throw new CostCliUsageError(`${label} exceeds the safe integer range.`);
  }
  return micros;
}

function parseCurrency(raw: string): string {
  if (!/^[A-Z]{3}$/.test(raw)) {
    throw new CostCliUsageError(
      `--currency must be an ISO-4217 alpha-3 code, got ${JSON.stringify(raw)}.`,
    );
  }
  return raw;
}

function defaultOperatorRef(options: CostCliOptions): string {
  if (options.operatorRef !== undefined && options.operatorRef.trim() !== "") {
    return options.operatorRef;
  }
  const fromEnv = process.env.USERNAME ?? process.env.USER ?? process.env.LOGNAME;
  return fromEnv !== undefined && fromEnv.trim() !== "" ? fromEnv : "local-operator";
}

/**
 * Runs one CLI invocation against an already-open store connection and returns
 * the process exit code. Never logs flag values it did not need; credentials
 * have no flag on this surface at all (ACR §6.9).
 */
export async function runCostCli(
  argv: readonly string[],
  options: CostCliOptions,
): Promise<number> {
  const io: CostCliIo = options.io ?? {
    stdout: (line) => process.stdout.write(`${line}\n`),
    stderr: (line) => process.stderr.write(`${line}\n`),
  };
  const api: CostGovernanceApi = createCostGovernanceApi({ connection: options.connection });

  try {
    const parsed = parseArgs(argv);
    if (parsed.errors.length > 0) {
      io.stderr(parsed.errors.join("\n"));
      io.stderr(USAGE);
      return 2;
    }
    const [command, subcommand] = parsed.positionals;

    if (command === "help" || command === undefined) {
      io.stdout(USAGE);
      return command === undefined ? 2 : 0;
    }

    if (command === "approve") {
      const estimateId = requireFlag(parsed, "estimate");
      const currency = parseCurrency(requireFlag(parsed, "currency"));
      const micros = parseMicros(requireFlag(parsed, "max-micros"), "--max-micros");
      const approverRef = parsed.flags.get("operator") ?? defaultOperatorRef(options);
      const approvedMaxAmount: Money = { currency, micros };
      const approval = await api.approveEstimate(estimateId, {
        approvedMaxAmount,
        approverRef,
        operatorConfirmed: true,
      });
      io.stdout(
        `approved ${approval.approvalId} estimate=${approval.estimateId} ` +
          `operator=${approval.approverRef} max=${formatMoney(approval.approvedMaxAmount)}`,
      );
      return 0;
    }

    if (command === "budget" && subcommand === "set") {
      const projectId = requireFlag(parsed, "project");
      const currency = parseCurrency(requireFlag(parsed, "currency"));
      const micros = parseMicros(requireFlag(parsed, "amount-micros"), "--amount-micros");
      await api.setProjectBudget(projectId, { currency, micros });
      io.stdout(`budget ${projectId} = ${formatMoney({ currency, micros })}`);
      return 0;
    }

    if (command === "budget" && subcommand === "show") {
      const projectId = requireFlag(parsed, "project");
      const summary = api.describeProjectCosts(projectId);
      io.stdout(JSON.stringify(summary, null, 2));
      return 0;
    }

    io.stderr(`unknown command ${JSON.stringify(parsed.positionals.join(" "))}`);
    io.stderr(USAGE);
    return 2;
  } catch (error) {
    if (error instanceof CostCliUsageError) {
      io.stderr(error.message);
      io.stderr(USAGE);
      return 2;
    }
    if (error instanceof CostGovernanceError) {
      io.stderr(`refused [${error.code}]: ${error.message}`);
      return 1;
    }
    io.stderr(`failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
