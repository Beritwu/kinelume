// ACR-SCENE-STUDIO-001: ST-01 boundary assertions for the prototype:
// no Node built-ins, no bare (third-party) imports, and the only route into FP52 is
// src/fp52.ts. Reads its own source with the Vitest (Node) runtime; the package code
// itself stays browser-safe.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL(".", import.meta.url));

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...sources(full));
    } else if (
      name.endsWith(".ts") &&
      !name.endsWith(".test.ts") &&
      !full.includes("test-support")
    ) {
      out.push(full);
    }
  }
  return out;
}

describe("ST-01 package boundary (prototype)", () => {
  const files = sources(root);
  const importRe = /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+["']([^"']+)["']/g;

  it("has source files", () => {
    expect(files.length).toBeGreaterThan(8);
  });

  it("imports nothing but relative modules (zero runtime dependencies, no node: built-ins)", () => {
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(importRe)) {
        const spec = m[1]!;
        expect(spec.startsWith("."), `${relative(root, file)} imports ${spec}`).toBe(true);
      }
      expect(text.includes("node:"), relative(root, file)).toBe(false);
      expect(/\brequire\(|process\.|__dirname|Buffer\b/.test(text), relative(root, file)).toBe(
        false,
      );
    }
  });

  it("reaches FP52 only through src/fp52.ts", () => {
    for (const file of files) {
      const rel = relative(root, file).replaceAll("\\", "/");
      const text = readFileSync(file, "utf8");
      const touchesCore = /\.\.\/motion-scene/.test(text);
      expect(touchesCore, rel).toBe(rel === "fp52.ts");
    }
  });

  it("does not use eval or dynamic code", () => {
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(/\beval\(|new Function\(/.test(text), relative(root, file)).toBe(false);
    }
  });
});
