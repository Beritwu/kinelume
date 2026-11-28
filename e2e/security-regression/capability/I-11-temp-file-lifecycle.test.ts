// I-11 (CAPABILITY-CONDITIONAL) — 临时文件生命周期.
//
// ARCHITECTURE.md §3 I-11, verbatim: "临时文件生命周期：TTL 或上下文管理；CAS/派生
// 缓存有清理策略".
//
// Observable surface at the process boundary: the process owns its workspace
// directory through a context lifecycle — `close()` closes the single Project
// Store and the workspace temp directory is then removable (no lingering handle or
// lock). The CAS/derived-cache TTL policy is a pure in-memory selector
// (`packages/project-store/src/cas/derived-cache-lifecycle.ts`) with no runtime
// store in v1, and is unit-verified by N09-09 §10 Test 5.
//
// INTERFACE_QUESTION (recorded in COVERAGE.md): there is no persistent derived
// cache in v1, so no expiry event is externally observable at the process boundary.
import { existsSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { startSecurityHarness } from "../harness/harness.js";

describe("I-11 — the process governs its temp files with a context lifecycle", () => {
  it("closing the process closes the store and releases the temp workspace", async () => {
    const harness = await startSecurityHarness();
    try {
      expect(existsSync(harness.dataDir)).toBe(true);
      await harness.close();
      expect(harness.runtime.status().closed).toBe(true);
      expect(existsSync(harness.dataDir)).toBe(false);
    } finally {
      await harness.close();
    }
  });
});
