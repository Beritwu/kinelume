// FP09-single-remotion-host — no second runtime identity guard
// (ACR-FACTORY-C-HOST-001 §6 item 4; node document §6 semantics 3).
//
// HyperFrames has NO independent renderer identity in the product: Remotion is
// the single composition host and its reference-reconstruction / trajectory /
// asset-hash / font-colour methods survive only as components, capabilities or
// Skills. Reviving a second runtime under that name is forbidden. This guard makes
// the negative fact executable: no source file under packages/*/src or apps/*/src
// declares a renderer/adapter identity named `hyperframes` (or any other second
// runtime), and the closed CORE/LEGACY renderer id sets contain only Remotion and
// the read-only legacy Canvas id.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { CORE_RENDERER_IDS, LEGACY_RENDERER_IDS, isCoreRendererId, isLegacyRendererId } from "./index.js";

/** The identity of any second runtime that must never be registered. */
const FORBIDDEN_RUNTIME_IDS = ["hyperframes", "motion-canvas", "blender"] as const;

/**
 * Matches a renderer/adapter identity assignment or registration of a second
 * runtime. Negative-path TEST files legitimately name forbidden ids (to prove
 * they are refused), so only NON-test source is scanned.
 */
const IDENTITY_PATTERNS: readonly RegExp[] = [
  /\brendererId\s*[:=]\s*["']hyperframes["']/i,
  /\brendererId\s*[:=]\s*["']motion-canvas["']/i,
  /\bregisterRenderer\w*\s*\(\s*["']hyperframes["']/i,
];

function walk(dir: string, out: string[]): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry === "node_modules" || entry === "dist" || entry === ".git") continue;
    const full = join(dir, entry);
    let isDir = false;
    try {
      isDir = statSync(full).isDirectory();
    } catch {
      continue;
    }
    if (isDir) {
      walk(full, out);
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
      out.push(full);
    }
  }
}

describe("FP09 §6 item 4 — no independent HyperFrames renderer identity", () => {
  it("the closed renderer id sets contain only Remotion and the read-only legacy Canvas id", () => {
    expect([...CORE_RENDERER_IDS]).toEqual(["remotion"]);
    expect([...LEGACY_RENDERER_IDS]).toEqual(["canvas"]);
    for (const id of FORBIDDEN_RUNTIME_IDS) {
      expect(isCoreRendererId(id)).toBe(false);
      expect(isLegacyRendererId(id)).toBe(false);
    }
  });

  it("no source file declares a HyperFrames (or other second-runtime) renderer identity", () => {
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
    const files: string[] = [];
    walk(join(repoRoot, "packages"), files);
    walk(join(repoRoot, "apps"), files);
    expect(files.length).toBeGreaterThan(0);

    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      if (IDENTITY_PATTERNS.some((pattern) => pattern.test(text))) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});
