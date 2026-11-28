// N08-05-escape-hatch-visibility-enforcement — model visibility policy.
//
// Authority:
//   - docs/construction/ARCHITECTURE.md §3 I-1 (任意代码执行通道默认不存在:
//     逃生口不进主工具表、对模型不可见、默认关闭; 若必须保留, 作为 app-only +
//     显式 opt-in + 独立进程) — 阻断级不变量.
//   - docs/construction/ARCHITECTURE.md §3 I-2 (Adapter 类型化封顶).
//   - docs/construction/ARCHITECTURE.md §2.1 AI-04 / §6 S1–S4 (工具面冻结,
//     S4 危险能力默认隐藏: 任何任意代码/未类型化入口默认 visibility ["app"] 或
//     不存在), as narrowed by ACR-002 / N08-01-FIX-01 to the 9 V1 capabilities.
//   - docs/research/motion-mcp-arch-review/15-mcp-tool-surface.md §5.2 rule 5,
//     §5.4 S4, §3.4 (L1 引擎逃生口: 少量、类型化、Renderer 作为枚举参数,
//     默认关闭/高级, 不为主通道).
//
// This module enforces the *policy*; it does not define the escape-hatch contract
// (that is N03-06, consumed read-only) nor the translation layer (that is N08-02).
// It is pure data + one dependency-free source scan; it executes nothing.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { type ToolDescriptor, type ToolVisibility } from "./contract.js";
import { TOOL_NAMES, listTools } from "./registry.js";

/**
 * The SEP-1865 visibility of a model-visible main-table tool (node §6.3).
 * `["model","app"]` = the model sees it and the app may call it.
 */
export const MODEL_VISIBLE_VISIBILITY: readonly ToolVisibility[] = Object.freeze(["model", "app"]);

/**
 * The SEP-1865 visibility of an app-only tool. `["app"]` = invisible to the
 * model and only reachable by the app (`15` §5.2 rule 5; `mcp-apps-ui.md` §4).
 */
export const APP_ONLY_VISIBILITY: readonly ToolVisibility[] = Object.freeze(["app"]);

/**
 * Danger markers used by the fail-closed source scan (node §6.4).
 *
 * These are the exact literals named by the node. They are matched as
 * *identifier segments* (see {@link dangerSegments}), not raw substrings: `exec`
 * also matches `execute`/`execution` by prefix, while `script` does **not**
 * match the ubiquitous JSON Schema key `description`, and `eval` does not match
 * `retrieval`. `script` covers `run_script`, `javascript`, …. See the node §12
 * limitation note: this is a *marker* scan, not a semantic taint analysis, so it
 * can both miss a danger that uses none of these words and misfire on prose that
 * legitimately uses one.
 */
export const DANGEROUS_CAPABILITY_KEYWORDS = ["exec", "eval", "arbitrary", "script"] as const;

/** One member of {@link DANGEROUS_CAPABILITY_KEYWORDS}. */
export type DangerousCapabilityKeyword = (typeof DANGEROUS_CAPABILITY_KEYWORDS)[number];

/** Split text into lower-case identifier segments (handles `snake_case` and `camelCase`). */
function dangerSegments(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((segment) => segment.length > 0);
}

/**
 * The danger markers present in `text`, matched by identifier segment: `exec`
 * and any `exec*` word (`execute`, `execution`), or an exact `eval`/`arbitrary`/
 * `script` segment.
 */
export function findDangerousKeywords(text: string): readonly DangerousCapabilityKeyword[] {
  const found = new Set<DangerousCapabilityKeyword>();
  for (const segment of dangerSegments(text)) {
    if (segment.startsWith("exec")) {
      found.add("exec");
    } else if (segment === "eval") {
      found.add("eval");
    } else if (segment === "arbitrary") {
      found.add("arbitrary");
    } else if (segment === "script") {
      found.add("script");
    }
  }
  return DANGEROUS_CAPABILITY_KEYWORDS.filter((keyword) => found.has(keyword));
}

/**
 * Directory names (relative to `src/tools/`) whose `.ts` files are tool
 * definition sources. The CI scan is scoped to these so that the policy,
 * validator and registry sources are not mistaken for tool definitions. The
 * scan additionally requires the `inputSchema` token, so a non-descriptor file
 * that merely lives in a definition directory is skipped.
 */
export const TOOL_DEFINITION_DIRS = ["schemas", "escape-hatch"] as const;

/** `true` iff `name` is one of the frozen N08-01-FIX-01 main-table tool names. */
export function isMainTableTool(name: string): boolean {
  return (TOOL_NAMES as readonly string[]).includes(name);
}

/** `true` iff `visibility` is exactly `["app"]` (model-invisible). */
export function isAppOnlyVisibility(visibility: readonly ToolVisibility[]): boolean {
  return visibility.length === 1 && visibility[0] === "app";
}

/** `true` iff `visibility` includes the `"model"` channel. */
export function isModelVisibleVisibility(visibility: readonly ToolVisibility[]): boolean {
  return visibility.includes("model");
}

/** `true` iff the descriptor is app-only (`_meta.ui.visibility === ["app"]`). */
export function isAppOnlyDescriptor(descriptor: ToolDescriptor): boolean {
  return isAppOnlyVisibility(descriptor._meta.ui.visibility);
}

/**
 * The danger markers present in a descriptor's `name` + `description` + serialized
 * `inputSchema`, matched by identifier segment. An empty result means "no marker
 * found".
 */
export function dangerousCapabilityMatches(
  descriptor: ToolDescriptor,
): readonly DangerousCapabilityKeyword[] {
  return findDangerousKeywords(
    `${descriptor.name}\n${descriptor.description}\n${JSON.stringify(descriptor.inputSchema)}`,
  );
}

/** `true` iff the descriptor carries at least one danger marker. */
export function isDangerousCapability(descriptor: ToolDescriptor): boolean {
  return dangerousCapabilityMatches(descriptor).length > 0;
}

/**
 * The visibility policy (node §9 `enforceVisibility(toolSchema) -> toolSchema`).
 *
 * A tool is model-visible **iff** it is a member of the frozen main table AND is
 * not a dangerous capability. Everything else — including any tool outside the
 * frozen surface, dangerous or not — is forced to `["app"]`. This is
 * deliberately fail-closed: an unrecognised tool can never leak into the model
 * surface, and a dangerous tool can never be model-visible even if its
 * descriptor claims `["model","app"]` (node §8: no "default on, user opted out"
 * anti-pattern, per I-14's spirit).
 */
export function enforceVisibility(descriptor: ToolDescriptor): ToolDescriptor {
  const modelVisible = isMainTableTool(descriptor.name) && !isDangerousCapability(descriptor);
  const visibility = modelVisible ? MODEL_VISIBLE_VISIBILITY : APP_ONLY_VISIBILITY;
  return Object.freeze({
    ...descriptor,
    _meta: Object.freeze({
      ui: Object.freeze({
        visibility,
      }),
    }),
  });
}

/**
 * The model-visible `tools/list` payload: `defs` after {@link enforceVisibility},
 * keeping only the entries whose enforced visibility includes `"model"`.
 *
 * With the frozen registry as input this returns exactly the 9 V1 tools (AC1).
 * Any out-of-main-table or dangerous descriptor is absent from this list.
 */
export function modelVisibleTools(
  defs: readonly ToolDescriptor[] = listTools(),
): readonly ToolDescriptor[] {
  return defs
    .map(enforceVisibility)
    .filter((descriptor) => isModelVisibleVisibility(descriptor._meta.ui.visibility));
}

/**
 * Strip top-level `allOf` from wire-advertised `inputSchema` so strict LLM MCP
 * clients (Claude Code / Anthropic / OpenAI / DeepSeek) do not drop tools like
 * `update_shot` at `tools/list` ingestion. Server-side `validateSchema` still
 * validates against the full canonical `ToolDescriptor.inputSchema` (with `allOf`).
 */
function stripWireUnsupportedKeywords(descriptor: ToolDescriptor): ToolDescriptor {
  const schema = descriptor.inputSchema as Record<string, unknown>;
  if (!("allOf" in schema)) {
    return descriptor;
  }
  const rest = Object.fromEntries(Object.entries(schema).filter(([k]) => k !== "allOf"));
  return Object.freeze({
    ...descriptor,
    inputSchema: Object.freeze(rest) as ToolDescriptor["inputSchema"],
  });
}

/** The `tools/list` response envelope over the enforced model-visible surface. */
export function modelVisibleToolsListResponse(defs: readonly ToolDescriptor[] = listTools()): {
  readonly tools: readonly ToolDescriptor[];
} {
  return { tools: modelVisibleTools(defs).map(stripWireUnsupportedKeywords) };
}

/** One visibility-policy violation, addressed to a tool name or the list itself. */
export interface VisibilityViolation {
  readonly path: string;
  readonly message: string;
}

/** Machine-readable result of {@link inspectVisibility}. */
export interface VisibilityReport {
  readonly enforced: boolean;
  readonly modelVisibleNames: readonly string[];
  readonly appOnlyNames: readonly string[];
  readonly dangerousModelVisible: readonly string[];
  readonly violations: readonly VisibilityViolation[];
}

/**
 * Inspect `defs` (default: the live registry) against the policy. It never
 * throws, so N08-06 / N09-01 can embed the report in their own assertions.
 */
export function inspectVisibility(defs: readonly ToolDescriptor[] = listTools()): VisibilityReport {
  const enforced = defs.map(enforceVisibility);
  const modelVisibleNames = enforced
    .filter((d) => isModelVisibleVisibility(d._meta.ui.visibility))
    .map((d) => d.name);
  const appOnlyNames = enforced.filter(isAppOnlyDescriptor).map((d) => d.name);

  // A declared-model-visible descriptor is the pre-enforcement claim. Enforcement
  // would hide it, so the violation is precisely "it claimed to be model-visible".
  const dangerousModelVisible = defs
    .filter((d) => isModelVisibleVisibility(d._meta.ui.visibility) && isDangerousCapability(d))
    .map((d) => d.name);

  const violations: VisibilityViolation[] = [];
  for (const descriptor of defs) {
    const claimsModelVisible = isModelVisibleVisibility(descriptor._meta.ui.visibility);
    if (isDangerousCapability(descriptor) && claimsModelVisible) {
      violations.push({
        path: descriptor.name,
        message: `dangerous capability ${descriptor.name} is declared model-visible; it must be ["app"]`,
      });
    }
    if (claimsModelVisible && !isMainTableTool(descriptor.name)) {
      violations.push({
        path: descriptor.name,
        message: `tool ${descriptor.name} is outside the frozen main table but is declared model-visible`,
      });
    }
  }
  if (modelVisibleNames.length !== TOOL_NAMES.length) {
    violations.push({
      path: "tools/list",
      message: `model-visible surface has ${modelVisibleNames.length} tools, expected ${TOOL_NAMES.length}`,
    });
  }

  return {
    enforced: violations.length === 0,
    modelVisibleNames,
    appOnlyNames,
    dangerousModelVisible,
    violations,
  };
}

/**
 * Throw a precise error unless the policy holds for `defs` (default: the live
 * registry). This is the CI/consumer assertion: the model-visible surface must
 * be exactly the frozen main table and must contain no dangerous capability.
 */
export function assertVisibilityEnforced(
  defs: readonly ToolDescriptor[] = listTools(),
): VisibilityReport {
  const report = inspectVisibility(defs);
  if (!report.enforced) {
    throw new Error(
      `visibility policy violated: modelVisible=[${report.modelVisibleNames.join(", ")}], ` +
        `dangerousModelVisible=[${report.dangerousModelVisible.join(", ")}], ` +
        `violations=[${report.violations.map((v) => `${v.path}: ${v.message}`).join("; ")}]`,
    );
  }
  return report;
}

// ---------------------------------------------------------------------------
// Fail-closed static scan (node §6.4 / §10.3 / AC2)
// ---------------------------------------------------------------------------

/** One in-memory source file for the scan. */
export interface ToolSourceFile {
  readonly path: string;
  readonly source: string;
}

/** One scanned tool-definition source that is a danger without explicit app-only visibility. */
export interface ToolSourceViolation {
  readonly path: string;
  readonly keywords: readonly DangerousCapabilityKeyword[];
  readonly message: string;
}

/** Result of scanning tool definition sources. */
export interface ToolSourceScanResult {
  readonly ok: boolean;
  readonly filesScanned: number;
  readonly violations: readonly ToolSourceViolation[];
}

/**
 * A source file counts as a tool definition when it contains the `inputSchema`
 * token. This excludes `contract.ts`, `schema-validator.ts`, `registry.ts`,
 * `visibility.ts` and test sources even when they live under a definition dir.
 */
export function isToolDefinitionSource(source: string): boolean {
  return /\binputSchema\b/.test(source);
}

/**
 * Matches an explicit app-only visibility declaration, e.g.
 * `visibility: ["app"]` or `visibility: [ "app" ]`. The bracket content must be
 * exactly `app` (so `["model","app"]` does NOT match). Requiring the literal
 * makes the check fail-closed: a dangerous tool that only *mentions* app-only in
 * prose does not pass.
 */
const EXPLICIT_APP_ONLY = /visibility\s*:\s*\[\s*["']app["']\s*\]/;

/**
 * Scan `files` for dangerous tool definitions lacking an explicit app-only
 * visibility declaration. A file that is not a tool definition (no
 * `inputSchema`) is skipped; a tool definition with no danger marker is skipped;
 * a dangerous tool definition that declares `visibility: ["app"]` passes.
 *
 * Any dangerous tool definition without the explicit declaration is a violation
 * (fail-closed), reported with its file path (AC2).
 */
export function scanToolDefinitionSources(files: readonly ToolSourceFile[]): ToolSourceScanResult {
  const violations: ToolSourceViolation[] = [];
  let filesScanned = 0;
  for (const file of files) {
    if (!isToolDefinitionSource(file.source)) {
      continue;
    }
    filesScanned += 1;
    const keywords = findDangerousKeywords(file.source);
    if (keywords.length === 0) {
      continue;
    }
    if (!EXPLICIT_APP_ONLY.test(file.source)) {
      violations.push({
        path: file.path,
        keywords,
        message: `tool definition contains dangerous keyword(s) [${keywords.join(
          ", ",
        )}] but does not declare visibility: ["app"]`,
      });
    }
  }
  return { ok: violations.length === 0, filesScanned, violations };
}

function listSourcesRecursively(root: string, dir: string): ToolSourceFile[] {
  const found: ToolSourceFile[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      found.push(...listSourcesRecursively(root, full));
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
      found.push({
        path: relative(root, full).replace(/\\/g, "/"),
        source: readFileSync(full, "utf8"),
      });
    }
  }
  return found;
}

/**
 * Read every non-test `.ts` tool definition source under `<toolsRoot>/<dir>` for
 * each {@link TOOL_DEFINITION_DIRS} entry.
 */
export function readToolDefinitionSources(toolsRoot: string): readonly ToolSourceFile[] {
  const files: ToolSourceFile[] = [];
  for (const dir of TOOL_DEFINITION_DIRS) {
    const full = join(toolsRoot, dir);
    try {
      files.push(...listSourcesRecursively(toolsRoot, full));
    } catch {
      // A definition dir may not exist yet (e.g. before any escape hatch lands).
    }
  }
  return files;
}

/**
 * The CI-runnable check: scan the real `src/tools/` definition directories. It
 * passes iff every tool definition that carries a danger marker is explicitly
 * app-only. It reads files only; it never imports or executes a tool.
 */
export function scanToolDefinitionDirectory(toolsRoot: string): ToolSourceScanResult {
  return scanToolDefinitionSources(readToolDefinitionSources(toolsRoot));
}
