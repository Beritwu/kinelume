// N04-08 browser-runtime-test-harness — aggregate-command meta-test (node §10).
//
// Verifies that the single N04 aggregate test entry point declared in the root
// `package.json` (node §6.4) actually covers every package that hosts N04-01..08
// tests: `@motion/browser-runtime` (N04-01..04) and `@motion/renderer-canvas`
// (N04-05..08). This keeps the "one command runs the whole major node" contract
// from silently rotting if a package is renamed or an N04 test moves.
//
// This is a contract check on the script string, not a recursive test run
// (spawning pnpm from inside vitest would be recursive and environment-bound);
// the actual execution is recorded in the node Construction Record.

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const ROOT_PACKAGE_JSON_URL = new URL("../../../package.json", import.meta.url);

interface RootPackageJson {
  readonly scripts?: Record<string, string>;
}

describe("N04-08 aggregate test command (§6.4, §10 meta-test)", () => {
  it("root package.json exposes test:n04 covering browser-runtime and renderer-canvas", () => {
    const raw = readFileSync(ROOT_PACKAGE_JSON_URL, "utf8");
    const manifest = JSON.parse(raw) as RootPackageJson;
    const script = manifest.scripts?.["test:n04"];

    expect(script, "root scripts['test:n04'] must exist").toBeTypeOf("string");
    expect(script).toContain("@motion/browser-runtime");
    expect(script).toContain("@motion/renderer-canvas");
  });
});
