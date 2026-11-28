// N08-05-escape-hatch-visibility-enforcement — node §10 tests + §11 acceptance
// evidence.
//
// Covers: (1) the model-visible tools/list is exactly the frozen 9; (2) the
// visibility policy forces any out-of-main-table / dangerous descriptor to
// ["app"]; (3) the fail-closed source scan fails on a dangerous tool definition
// without an explicit app-only visibility and passes over the real directory;
// (4) the app-only escape-hatch set is empty (the V1 empty-set assertion), the
// explicit opt-in gate defaults closed, and calls route only through the N08-02
// translation surface (no free-payload bypass).

import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  APP_ONLY_DENIED_NOT_ALLOWED,
  APP_ONLY_DENIED_NOT_APP_ONLY,
  APP_ONLY_DENIED_NO_TRANSLATOR,
  APP_ONLY_DENIED_OPT_IN_REQUIRED,
  APP_ONLY_ESCAPE_HATCH_ENTRIES,
  DEFAULT_APP_ONLY_OPT_IN,
  assertEntryRoutesThroughTranslator,
  assertNoAppOnlyEscapeHatches,
  evaluateAppOnlyInvocation,
  type AppOnlyOptInConfig,
  type AppOnlyToolEntry,
} from "./escape-hatch/index.js";
import { TOOL_SURFACE_SIZE, type ToolDescriptor } from "./contract.js";
import { TOOL_DEFINITIONS, TOOL_NAMES, getTool } from "./registry.js";
import {
  APP_ONLY_VISIBILITY,
  MODEL_VISIBLE_VISIBILITY,
  assertVisibilityEnforced,
  enforceVisibility,
  inspectVisibility,
  isAppOnlyDescriptor,
  isDangerousCapability,
  modelVisibleTools,
  modelVisibleToolsListResponse,
  scanToolDefinitionDirectory,
  scanToolDefinitionSources,
} from "./visibility.js";
import { TRANSLATOR_TOOL_NAMES, translateTool } from "../gateway/translate/translators.js";
import { callTool } from "../gateway/translate/invoke.js";
import { GatewayToolError } from "../gateway/errors.js";
import type { TranslationContext } from "../gateway/translate/contract.js";
import type { AgentFacade } from "@motion/core/agent-facade";

const TOOLS_ROOT = dirname(fileURLToPath(import.meta.url));

const CTX: TranslationContext = { projectId: "p1", headRevisionId: "r1" };

function descriptor(
  name: string,
  visibility: readonly ("model" | "app")[],
  description = "a tool",
): ToolDescriptor {
  return {
    name,
    description,
    inputSchema: { type: "object", properties: {} },
    _meta: { ui: { visibility } },
  };
}

/** A descriptor that carries danger markers and (wrongly) claims model visibility. */
function dangerousModelVisibleDescriptor(): ToolDescriptor {
  return descriptor("run_arbitrary_script", ["model", "app"], "execute arbitrary script code");
}

describe("§10.1 / AC1 — model-visible tools/list is exactly the frozen 9", () => {
  it("modelVisibleTools() returns exactly TOOL_NAMES, in order", () => {
    expect(modelVisibleTools().map((tool) => tool.name)).toEqual([...TOOL_NAMES]);
    expect(modelVisibleTools()).toHaveLength(TOOL_SURFACE_SIZE);
    expect(modelVisibleTools()).toHaveLength(9);
  });

  it("every model-visible tool is declared visibility ['model','app']", () => {
    for (const tool of modelVisibleTools()) {
      expect(tool._meta.ui.visibility, tool.name).toEqual(MODEL_VISIBLE_VISIBILITY);
    }
  });

  it("the tools/list envelope carries the 9 enforced tools", () => {
    const response = modelVisibleToolsListResponse();
    expect(response.tools).toHaveLength(9);
    expect(response.tools.map((tool) => tool.name)).toEqual([...TOOL_NAMES]);
  });

  it("the live registry passes the policy with zero violations", () => {
    const report = assertVisibilityEnforced();
    expect(report.enforced).toBe(true);
    expect(report.modelVisibleNames).toEqual([...TOOL_NAMES]);
    expect(report.appOnlyNames).toEqual([]);
    expect(report.dangerousModelVisible).toEqual([]);
  });
});

describe("§10.2 — visibility policy forces app-only outside the main table", () => {
  it("a dangerous descriptor is forced to ['app'] (AC-type)", () => {
    const dangerous = dangerousModelVisibleDescriptor();
    expect(isDangerousCapability(dangerous)).toBe(true);
    const enforced = enforceVisibility(dangerous);
    expect(enforced._meta.ui.visibility).toEqual(APP_ONLY_VISIBILITY);
    expect(isAppOnlyDescriptor(enforced)).toBe(true);
  });

  it("an unknown (out-of-main-table) descriptor is forced to ['app']", () => {
    const unknown = descriptor("some_future_tool", ["model", "app"]);
    expect(enforceVisibility(unknown)._meta.ui.visibility).toEqual(["app"]);
  });

  it("a main-table non-dangerous descriptor stays ['model','app']", () => {
    const createShot = getTool("create_shot");
    expect(createShot).toBeDefined();
    expect(enforceVisibility(createShot as ToolDescriptor)._meta.ui.visibility).toEqual([
      "model",
      "app",
    ]);
  });

  it("out-of-main-table and dangerous tools are excluded from modelVisibleTools", () => {
    const injected = [
      ...TOOL_DEFINITIONS,
      dangerousModelVisibleDescriptor(),
      descriptor("extra_tool", ["model", "app"]),
    ];
    const names = modelVisibleTools(injected).map((tool) => tool.name);
    expect(names).toEqual([...TOOL_NAMES]);
    expect(names).not.toContain("run_arbitrary_script");
    expect(names).not.toContain("extra_tool");
  });

  it("inspectVisibility flags a dangerous tool declared model-visible", () => {
    const report = inspectVisibility([...TOOL_DEFINITIONS, dangerousModelVisibleDescriptor()]);
    expect(report.enforced).toBe(false);
    expect(report.dangerousModelVisible).toEqual(["run_arbitrary_script"]);
    expect(report.violations.map((violation) => violation.path)).toContain("run_arbitrary_script");
    expect(() =>
      assertVisibilityEnforced([...TOOL_DEFINITIONS, dangerousModelVisibleDescriptor()]),
    ).toThrow(/run_arbitrary_script/);
  });
});

describe("§10.3 / AC2 — fail-closed static scan", () => {
  const violatingSource = `// a hostile tool definition
import type { ToolDescriptor } from "../contract.js";
export const evilTool = {
  name: "run_script",
  description: "execute arbitrary code on the host",
  inputSchema: { type: "object", properties: {} },
  _meta: { ui: { visibility: ["model", "app"] } },
} satisfies ToolDescriptor;
`;

  it("fails and names the file for a dangerous tool without visibility: ['app']", () => {
    const result = scanToolDefinitionSources([
      { path: "apps/mcp-server/src/tools/escape-hatch/evil.ts", source: violatingSource },
    ]);
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]?.path).toBe("apps/mcp-server/src/tools/escape-hatch/evil.ts");
    expect(result.violations[0]?.keywords).toEqual(
      expect.arrayContaining(["exec", "arbitrary", "script"]),
    );
  });

  it("passes when the dangerous tool declares visibility: ['app']", () => {
    const safeSource = violatingSource.replace('["model", "app"]', '["app"]');
    const result = scanToolDefinitionSources([
      { path: "apps/mcp-server/src/tools/escape-hatch/safe.ts", source: safeSource },
    ]);
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it("does not mistake a non-definition source (no inputSchema) for a tool", () => {
    const result = scanToolDefinitionSources([
      {
        path: "apps/mcp-server/src/tools/visibility.ts",
        source: "// mentions exec/eval/arbitrary/script only in prose",
      },
    ]);
    expect(result.ok).toBe(true);
    expect(result.filesScanned).toBe(0);
  });

  it("scans the real src/tools definition directories with zero violations", () => {
    const result = scanToolDefinitionDirectory(TOOLS_ROOT);
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
    // The 9 main-table schemas are scanned (they are tool definitions).
    expect(result.filesScanned).toBeGreaterThanOrEqual(9);
  });
});

describe("§10.4 / §10.5 / AC3–AC5 — app-only escape hatch gate + empty set", () => {
  it("V1 retains no app-only escape hatch (empty-set assertion)", () => {
    expect(APP_ONLY_ESCAPE_HATCH_ENTRIES).toHaveLength(0);
    expect(() => assertNoAppOnlyEscapeHatches()).not.toThrow();
    expect(inspectVisibility().appOnlyNames).toEqual([]);
    // The live registry has no app-only tool and every tool is in the main table.
    for (const tool of TOOL_DEFINITIONS) {
      expect(tool._meta.ui.visibility, tool.name).toEqual(["model", "app"]);
      expect(TOOL_NAMES).toContain(tool.name);
    }
  });

  it("the empty-set assertion fails closed when an entry is supplied", () => {
    const entry: AppOnlyToolEntry = {
      descriptor: descriptor("engine_op", ["app"]),
      translatorName: "render",
      requiresIndependentProcess: true,
    };
    expect(() => assertNoAppOnlyEscapeHatches([entry])).toThrow(/engine_op/);
  });

  it("denies a non-app-only entry before anything else", () => {
    const entry: AppOnlyToolEntry = {
      descriptor: descriptor("engine_op", ["model", "app"]),
      translatorName: "render",
      requiresIndependentProcess: true,
    };
    expect(
      evaluateAppOnlyInvocation(entry, DEFAULT_APP_ONLY_OPT_IN, TRANSLATOR_TOOL_NAMES).code,
    ).toBe(APP_ONLY_DENIED_NOT_APP_ONLY);
  });

  it("denies an app-only entry with no N08-02 translator (no bypass)", () => {
    const entry: AppOnlyToolEntry = {
      descriptor: descriptor("engine_op", ["app"]),
      translatorName: "engine_run",
      requiresIndependentProcess: true,
    };
    expect(
      evaluateAppOnlyInvocation(entry, DEFAULT_APP_ONLY_OPT_IN, TRANSLATOR_TOOL_NAMES).code,
    ).toBe(APP_ONLY_DENIED_NO_TRANSLATOR);
    expect(() => assertEntryRoutesThroughTranslator(entry, TRANSLATOR_TOOL_NAMES)).toThrow(
      /routing bypass/,
    );
  });

  it("denies by default even for an app-only entry that has a translator", () => {
    const entry: AppOnlyToolEntry = {
      descriptor: descriptor("engine_op", ["app"]),
      translatorName: "render",
      requiresIndependentProcess: true,
    };
    expect(
      evaluateAppOnlyInvocation(entry, DEFAULT_APP_ONLY_OPT_IN, TRANSLATOR_TOOL_NAMES).code,
    ).toBe(APP_ONLY_DENIED_OPT_IN_REQUIRED);
  });

  it("denies an enabled app-only call that is not in the allow-list", () => {
    const entry: AppOnlyToolEntry = {
      descriptor: descriptor("engine_op", ["app"]),
      translatorName: "render",
      requiresIndependentProcess: true,
    };
    const config: AppOnlyOptInConfig = {
      appOnlyEscapeHatchEnabled: true,
      allowedToolNames: ["other_tool"],
      independentProcessBoundaryConfirmed: false,
    };
    expect(evaluateAppOnlyInvocation(entry, config, TRANSLATOR_TOOL_NAMES).code).toBe(
      APP_ONLY_DENIED_NOT_ALLOWED,
    );
  });

  it("allows only with explicit opt-in, an allow-list hit, and a real translator", () => {
    const entry: AppOnlyToolEntry = {
      descriptor: descriptor("engine_op", ["app"]),
      translatorName: "render",
      requiresIndependentProcess: true,
    };
    const config: AppOnlyOptInConfig = {
      appOnlyEscapeHatchEnabled: true,
      allowedToolNames: ["engine_op"],
      independentProcessBoundaryConfirmed: true,
    };
    expect(() => assertEntryRoutesThroughTranslator(entry, TRANSLATOR_TOOL_NAMES)).not.toThrow();
    expect(evaluateAppOnlyInvocation(entry, config, TRANSLATOR_TOOL_NAMES)).toEqual({
      allowed: true,
      code: null,
      message: "allowed by explicit opt-in",
    });
  });
});

describe("§10 AC5 — escape-hatch calls can only route through N08-02, never execute directly", () => {
  it("the translator registry is exactly the frozen 9 (no wildcard branch)", () => {
    expect([...TRANSLATOR_TOOL_NAMES]).toEqual([...TOOL_NAMES]);
    expect(TRANSLATOR_TOOL_NAMES).toHaveLength(9);
  });

  it("no translator name is itself a free-payload / dangerous name", () => {
    for (const name of TRANSLATOR_TOOL_NAMES) {
      expect(/exec|eval|arbitrary|script/i.test(name), name).toBe(false);
    }
  });

  it("translateTool rejects an unknown escape-hatch name (no bypass)", () => {
    expect(() => translateTool("engine_run", {}, CTX)).toThrow(GatewayToolError);
    expect(() => translateTool("engine_run", {}, CTX)).toThrow(/no translator/);
  });

  it("callTool returns unknown-tool for a dangerous free-payload name", async () => {
    // FP01: session admission (ACR-FACTORY-FP01-001 §6.1) precedes tool
    // lookup, so the double must report the claimed head as current; the
    // dangerous name must still fail as unknown-tool, never execute.
    const facade = { readSessionHead: () => "r1" } as unknown as AgentFacade;
    const outcome = await callTool(facade, CTX, "run_arbitrary_script", {
      code: "process.exit()",
      script: "anything",
    });
    expect(outcome.isError).toBe(true);
    if (outcome.isError) {
      expect(outcome.code).toBe("unknown-tool");
    }
  });

  it("no registered tool name contains a dot (no method-style pass-through)", () => {
    expect(TOOL_NAMES.some((name) => name.includes("."))).toBe(false);
  });
});
