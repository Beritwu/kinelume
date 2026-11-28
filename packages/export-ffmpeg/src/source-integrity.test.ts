// N05-04 §10 test — "single call point" static evidence for this package's own
// request construction: no shell=True equivalent and no string-concatenated
// FFmpeg filter construction. This is a source scan because those are exactly
// the properties that must not exist anywhere in the client.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC_DIR = fileURLToPath(new URL(".", import.meta.url));

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...sourceFiles(full));
      continue;
    }
    if (
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".d.ts") &&
      statSync(full).isFile()
    ) {
      found.push(full);
    }
  }
  return found;
}

const FILES = sourceFiles(SRC_DIR);
const CORPUS = FILES.map((file) => readFileSync(file, "utf8")).join("\n");

describe("export-ffmpeg source integrity (I-13)", () => {
  it("has source files to scan", () => {
    expect(FILES.length).toBeGreaterThan(0);
  });

  it("never enables a shell (no shell: true)", () => {
    expect(CORPUS).not.toMatch(/\bshell\s*:\s*true\b/);
    // The bounded process runner must explicitly disable the shell.
    expect(CORPUS).toMatch(/\bshell\s*:\s*false\b/);
  });

  it("never builds an FFmpeg filter string", () => {
    expect(CORPUS).not.toContain("-filter_complex");
    expect(CORPUS).not.toContain("-vf");
    expect(CORPUS).not.toContain("-filter:v");
    expect(CORPUS).not.toContain("-filter:a");
  });

  it("only ever starts the kinocut binary, never ffmpeg/ffprobe", () => {
    expect(CORPUS).not.toMatch(
      /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*\(\s*["'`]\s*(?:[^"'`\n]*[/\\])?ff(?:mpeg|probe)(?:\.exe)?["'`]/i,
    );
  });
});
