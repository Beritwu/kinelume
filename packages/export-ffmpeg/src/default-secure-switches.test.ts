// N09-08-default-secure-switches-audit — I-14 default-value audit for
// @motion/export-ffmpeg (path whitelist + resource quota).
//
// Node doc docs/construction/N09-security-hardening/N09-08-default-secure-switches-audit.md
// §10 Test 1: read each switch's effective value with no override and assert it
// is safe/strict. This file adds no switch (node §8).

import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ExportError } from "./errors.js";
import {
  DEFAULT_EXPORT_TIMEOUT_MS,
  DEFAULT_KINOCUT_COMMAND,
  DEFAULT_MAX_STDERR_BYTES,
  DEFAULT_MAX_STDOUT_BYTES,
} from "./contracts.js";
import { createPathPolicy, validateInputPath, validateOutputPath } from "./paths.js";

let workspace: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "n09-08-export-"));
});

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
});

describe("I-3 — the path whitelist defaults to fail-closed", () => {
  it("a policy with no allowed roots is refused (no implicit allow-all default)", () => {
    expect(() => createPathPolicy([])).toThrow(ExportError);
    expect(() => createPathPolicy([])).toThrow(/at least one allowed root/);
  });

  it("a path outside the only allowed root is rejected", () => {
    const root = join(workspace, "allowed");
    const outside = join(workspace, "outside");
    mkdirSync(root);
    mkdirSync(outside);
    const policy = createPathPolicy([root]);
    expect(() => validateInputPath(policy, outside)).toThrow(/outside every allowed root/);
    expect(() => validateOutputPath(policy, join(outside, "out.mp4"))).toThrow(
      /outside every allowed root/,
    );
  });
});

describe("I-4 — the resource quota defaults to finite, bounded limits", () => {
  it("the default timeout and byte ceilings are positive finite integers", () => {
    for (const value of [
      DEFAULT_EXPORT_TIMEOUT_MS,
      DEFAULT_MAX_STDOUT_BYTES,
      DEFAULT_MAX_STDERR_BYTES,
    ]) {
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThan(0);
    }
    expect(DEFAULT_EXPORT_TIMEOUT_MS).toBe(600_000);
  });

  it("the kinocut command default is a bare token (no shell line, no arguments)", () => {
    expect(DEFAULT_KINOCUT_COMMAND).toBe("kino");
    expect(DEFAULT_KINOCUT_COMMAND).not.toMatch(/[\s;&|]/);
  });
});
