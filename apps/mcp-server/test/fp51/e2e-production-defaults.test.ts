// FP51 §10 test 10 — the N10-02 e2e static guard.
//
// The story's bootstrap must run the PRODUCTION defaults. This pure file scan
// (no Chrome) fails if `bootstrap.ts` reintroduces a harness seam or copies the
// expected spec into a facts object.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..", "..", "..");
const bootstrapPath = resolve(repoRoot, "e2e", "happy-path", "bootstrap.ts");

describe("FP51 §10 test 10 — N10-02 bootstrap runs production defaults", () => {
  const source = readFileSync(bootstrapPath, "utf8");

  it.each([
    "adapters:",
    "renderStep",
    "exportInvoker",
    "artifactProbe",
    "effectModules",
    "n05-e2e",
    "createHarness",
    "expectedSpec",
  ])("bootstrap.ts must not contain %s", (token) => {
    expect(source, `bootstrap.ts must not inject/copy: ${token}`).not.toContain(token);
  });

  it("passes only the workspace bootstrap parameters to the production root", () => {
    expect(source).toContain("createMcpServerRuntime({");
    expect(source).toContain("projectComposition");
    expect(source).toContain("projectSeed");
    expect(source).toContain("outputDirectory");
  });
});
