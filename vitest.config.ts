import { defineConfig } from "vitest/config";

// N01-03-test-harness-bootstrap: root-level Vitest discovery for the whole
// pnpm workspace. Every member keeps exactly one placeholder test under
// src/**/*.test.ts so the shared command `pnpm test` (and `pnpm -r test`)
// reports one test file per workspace member.
export default defineConfig({
  test: {
    environment: "node",
    include: [
      "apps/*/src/**/*.test.ts",
      // N08-06 gateway-mcp-test-harness: the N08 major-node integration suite and
      // its shared fixture live under apps/*/test/ (mirrors the packages/*/test
      // major-node pattern established by N04-08).
      "apps/*/test/**/*.test.ts",
      "packages/*/src/**/*.test.ts",
      // N04-08 browser-runtime-test-harness: the major-node-level end-to-end
      // determinism suite and its shared fixtures live under packages/*/test/.
      "packages/*/test/**/*.test.ts",
      // M8-01 final acceptance: the unconditional real-Chrome + real-Blender
      // four-film E2E suite lives under e2e/m8-four-films/.
      "e2e/m8-four-films/**/*.test.ts",
      // CLOSURE-S1: real 15-package V2 + 130-package legacy integration suite.
      "e2e/closure-s1/**/*.test.ts",
    ],
  },
});
