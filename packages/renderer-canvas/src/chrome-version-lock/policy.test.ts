// N04-07 Chrome Version Lock Policy — unit tests.
//
// Covers node document §10 (Tests Required) and the Given/When/Then acceptance
// criteria of §11. The integration test that actually launches a headless
// browser lives in `chrome-version-lock.integration.test.ts` and is conditional
// on a downloaded browser being present.
import { describe, expect, it } from "vitest";
import {
  assertChromeVersionLocked,
  ChromeVersionLockError,
  getLockedChromeVersion,
  LOCKED_CHROME_VERSION,
  normalizeChromeVersion,
  verifyChromeVersion,
} from "./policy.js";

describe("N04-07 chrome-version-lock policy", () => {
  it("pins an explicit, non-empty Chrome version constant", () => {
    // The lock value is a concrete engineering decision recorded in the
    // Construction Record; it must be a literal dotted version, not empty.
    expect(LOCKED_CHROME_VERSION).toMatch(/^\d+(?:\.\d+)+$/);
    expect(getLockedChromeVersion()).toBe(LOCKED_CHROME_VERSION);
  });

  it("§11.1 — verifyChromeVersion(locked) returns matches: true", () => {
    const locked = getLockedChromeVersion();
    expect(verifyChromeVersion(locked)).toEqual({
      matches: true,
      expected: locked,
      actual: locked,
    });
  });

  it("§11.2 — verifyChromeVersion(different) returns matches: false with expected/actual", () => {
    const locked = getLockedChromeVersion();
    const different = "999.0.0.1";
    expect(verifyChromeVersion(different)).toEqual({
      matches: false,
      expected: locked,
      actual: different,
    });
  });

  it("normalizes a product-prefixed browser version before comparing", () => {
    const locked = getLockedChromeVersion();
    expect(normalizeChromeVersion(`HeadlessChrome/${locked}`)).toBe(locked);
    expect(verifyChromeVersion(`HeadlessChrome/${locked}`).matches).toBe(true);
    expect(verifyChromeVersion(`Chrome/${locked}`).matches).toBe(true);
  });

  it("§11.3 — assertChromeVersionLocked does not throw for the locked version", () => {
    expect(() => assertChromeVersionLocked(getLockedChromeVersion())).not.toThrow();
    expect(() =>
      assertChromeVersionLocked(`HeadlessChrome/${getLockedChromeVersion()}`),
    ).not.toThrow();
  });

  it("§11.3 — assertChromeVersionLocked throws an error naming both versions on mismatch", () => {
    const locked = getLockedChromeVersion();
    const different = "999.0.0.1";
    let caught: unknown;
    expect(() => {
      try {
        assertChromeVersionLocked(different);
      } catch (error) {
        caught = error;
        throw error;
      }
    }).toThrow(ChromeVersionLockError);

    expect(caught).toBeInstanceOf(ChromeVersionLockError);
    const error = caught as ChromeVersionLockError;
    expect(error.message).toContain(locked);
    expect(error.message).toContain(different);
    expect(error.expected).toBe(locked);
    expect(error.actual).toBe(different);
  });
});
