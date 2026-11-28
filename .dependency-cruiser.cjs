/* eslint-disable @typescript-eslint/no-require-imports */
// Dependency boundary enforcement for ARCHITECTURE.md §9 (frozen construction decision).
//
// Source of truth for the four rules:
//   docs/construction/ARCHITECTURE.md §9 「包拓扑与依赖边界」:
//     - packages/protocol 零依赖 core 或渲染器包。
//     - packages/core 不直接 import 具体渲染器包（仅经适配器契约间接引用）。
//     - 渲染器包不得直接修改 canonical Project 状态。
//     - apps/mcp-* 是适配器/视图，不是领域逻辑所有者。
//
// This file is both:
//   1. the dependency-cruiser configuration (a valid `forbidden` ruleset), and
//   2. runnable as a checker (`node .dependency-cruiser.cjs`) that enforces the
//      same four rules over (a) the import graph via dependency-cruiser and
//      (b) declared workspace dependencies in each member's package.json.
//
// (b) is required because dependency-cruiser analyzes import statements only: a
// dependency declared in package.json without a matching source import produces
// no graph edge, yet it is still a package-topology boundary violation of §9
// and must fail closed. Both checks share the rule table below as the single
// source of truth.
//
// The renderer family is matched with a wildcard pattern (`renderer-*` plus the
// future `export-*` family introduced by N05-04) so that newly added renderer /
// export packages are covered without editing this file. No concrete future
// package name (e.g. packages/export-ffmpeg) is written here.
//
// Any matched violation is reported with severity "error", which makes the CLI
// exit with a non-zero status code, so `pnpm check:boundaries` and the `verify`
// aggregate fail closed on boundary violations.

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const RENDERER_FAMILY_DIR = "packages/(?:renderer-[^/]+|export-[^/]+)";

// I-7 (FP47-external-model-gateway-core): the render process, Chrome, the MCP
// App view and component bundles must hold NO handle to the external model
// gateway. Its module lives only behind the `@motion/core/gateway` entry, which
// is deliberately NOT on the `@motion/core` root surface, and this rule forbids
// the render/browser family from importing the subpath at all.
const RENDER_CODE_DIR = `(?:${RENDERER_FAMILY_DIR}|packages/browser-runtime|apps/mcp-app)`;

const FORBIDDEN = [
  {
    name: "rule-A-protocol-zero-core-renderer",
    severity: "error",
    comment:
      "ARCHITECTURE.md §9: packages/protocol 零依赖 core 或渲染器包。",
    from: { path: "^packages/protocol(?:/|$)" },
    to: {
      path: `^packages/(?:core(?:/|$))|^${RENDERER_FAMILY_DIR}(?:/|$)`,
    },
  },
  {
    name: "rule-B-core-no-direct-renderer",
    severity: "error",
    comment:
      "ARCHITECTURE.md §9: packages/core 不直接 import 具体渲染器包。",
    from: { path: "^packages/core(?:/|$)" },
    to: { path: `^${RENDERER_FAMILY_DIR}(?:/|$)` },
  },
  {
    name: "rule-C-renderer-no-project-store-write",
    severity: "error",
    comment:
      "ARCHITECTURE.md §9: 渲染器包不得直接修改 canonical Project 状态（骨架阶段以禁止依赖 packages/project-store 整包的粗粒度形式落地，待 N02 产出读写接口后细化）。",
    from: { path: `^${RENDERER_FAMILY_DIR}(?:/|$)` },
    to: { path: "^packages/project-store(?:/|$)" },
  },
  {
    name: "rule-D-apps-not-imported-by-packages",
    severity: "error",
    comment:
      "ARCHITECTURE.md §9: apps/mcp-* 是适配器/视图，不是领域逻辑所有者，不得被任何 packages/** import。",
    from: { path: "^packages(?:/|$)" },
    to: { path: "^apps/mcp-[^/]+(?:/|$)" },
  },
  {
    name: "rule-E-render-code-no-gateway",
    severity: "error",
    comment:
      "ARCHITECTURE.md §3 I-7 (FP47-external-model-gateway-core): 渲染进程、Chrome、MCP App 视图与组件代码拿不到外部模型网关句柄（只能经 app 侧 `@motion/core/gateway` 入口，且该入口不在 `@motion/core` 根面上）。",
    from: { path: `^${RENDER_CODE_DIR}(?:/|$)` },
    to: { path: "^packages/core/src/gateway(?:/|$)" },
  },
];

// Rules applied to declared workspace dependencies. `from`/`to` match a member
// directory (e.g. "packages/protocol"), not a module file.
const DECLARED_RULES = FORBIDDEN.map((rule) => ({
  name: rule.name,
  comment: rule.comment,
  from: rule.from.path,
  to: rule.to.path,
}));

const WORKSPACE_ROOTS = ["packages", "apps"];
// Non-dev dependency fields count as topology edges: devDependencies are
// build/test-time only and are intentionally out of scope for §9 runtime
// boundaries.
const DEPENDENCY_FIELDS = [
  "dependencies",
  "peerDependencies",
  "optionalDependencies",
];

function readWorkspaceMembers() {
  const members = [];
  for (const root of WORKSPACE_ROOTS) {
    const absRoot = path.join(__dirname, root);
    if (!fs.existsSync(absRoot)) continue;
    for (const entry of fs.readdirSync(absRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = path.join(absRoot, entry.name, "package.json");
      if (!fs.existsSync(pkgPath)) continue;
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      const deps = [];
      for (const field of DEPENDENCY_FIELDS) {
        const block = pkg[field];
        if (!block || typeof block !== "object") continue;
        for (const name of Object.keys(block)) deps.push({ name, field });
      }
      members.push({ dir: `${root}/${entry.name}`, name: pkg.name, deps });
    }
  }
  return members;
}

function checkDeclaredDependencies() {
  const members = readWorkspaceMembers();
  const dirByName = new Map();
  for (const member of members) {
    if (member.name) dirByName.set(member.name, member.dir);
  }

  const violations = [];
  for (const member of members) {
    if (!member.dir.startsWith("packages/")) continue;
    for (const dep of member.deps) {
      const toDir = dirByName.get(dep.name);
      if (!toDir) continue;
      for (const rule of DECLARED_RULES) {
        if (
          new RegExp(rule.from).test(member.dir) &&
          new RegExp(rule.to).test(toDir)
        ) {
          violations.push({ rule, member, dep, toDir });
        }
      }
    }
  }
  return violations;
}

function reportDeclaredViolations(violations) {
  if (violations.length === 0) return 0;
  for (const { rule, member, dep, toDir } of violations) {
    process.stderr.write(
      `\n  error ${rule.name}: ${member.dir}/package.json ` +
        `declares dependency "${dep.name}" (${dep.field}) -> ${toDir}\n`,
    );
    process.stderr.write(`    ${rule.comment}\n`);
  }
  process.stderr.write(
    `\n✖ ${violations.length} declared-dependency boundary violation(s) found\n`,
  );
  return violations.length;
}

function runDependencyCruiser() {
  const bin = path.join(
    __dirname,
    "node_modules",
    "dependency-cruiser",
    "bin",
    "dependency-cruiser.mjs",
  );
  const result = spawnSync(
    process.execPath,
    [bin, "--config", __filename, "apps", "packages"],
    { stdio: "inherit" },
  );
  if (result.error) {
    process.stderr.write(
      `\n  error: failed to run dependency-cruiser: ${result.error.message}\n`,
    );
    return 1;
  }
  return result.status === null ? 1 : result.status;
}

module.exports = {
  forbidden: FORBIDDEN,
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.base.json" },
    combinedDependencies: true,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json"],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};

if (require.main === module) {
  process.stderr.write(
    "[check:boundaries] import graph (dependency-cruiser):\n",
  );
  const cruiseStatus = runDependencyCruiser();

  process.stderr.write(
    "[check:boundaries] declared workspace dependencies:\n",
  );
  const declaredViolations = reportDeclaredViolations(
    checkDeclaredDependencies(),
  );

  if (declaredViolations === 0) {
    process.stderr.write(
      "\n✔ no declared-dependency boundary violations found\n",
    );
  }

  process.exitCode = cruiseStatus !== 0 || declaredViolations > 0 ? 1 : 0;
}
