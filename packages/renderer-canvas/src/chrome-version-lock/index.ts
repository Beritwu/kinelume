/**
 * N04-07 Chrome Version Lock Policy — public `@motion/renderer-canvas/chrome-version-lock`
 * entry.
 *
 * N04-05/N04-06 (Canvas adapters) call `assertChromeVersionLocked` right after a
 * headless browser is launched; N05 adapters that share this Chrome build reuse
 * `getLockedChromeVersion` rather than redefining a version constant (see
 * `docs/construction/N04-browser-runtime/N04-07-chrome-version-lock-policy.md` §9).
 */
export {
  assertChromeVersionLocked,
  ChromeVersionLockError,
  getLockedChromeVersion,
  LOCKED_CHROME_VERSION,
  normalizeChromeVersion,
  verifyChromeVersion,
} from "./policy.js";
export type { ChromeVersionVerification } from "./policy.js";
