import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// N10-04-e2e-security-invariant-regression — dedicated Vitest project for the
// I-1..I-14 security regression. It lives outside the root `pnpm test` include
// globs on purpose: the suite is run explicitly via
// `pnpm run test:e2e:security` (see `run.mjs`) so it never inflates the default
// regression run, and it is tiered by directory (blocking / compliance /
// capability) per ARCHITECTURE.md §3.1.
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");

export default defineConfig({
  root: repoRoot,
  test: {
    environment: "node",
    include: ["e2e/security-regression/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
