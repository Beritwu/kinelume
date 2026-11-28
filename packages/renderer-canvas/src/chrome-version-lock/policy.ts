/**
 * N04-07 — Chrome / headless browser version lock policy.
 *
 * Determinism of the Canvas (and any future headless browser) rendering path
 * depends on a fixed browser engine build: Chrome/Chromium rendering details can
 * drift between releases, so the engine version is an input to every rendered
 * frame. This module pins one explicit Chrome/Chromium version for all headless
 * rendering paths and makes a mismatch a hard failure at browser startup.
 *
 * Locked version: `154.0.8037.57`
 * Selection basis: aligned with the Chromium build pinned by the headless
 * browser automation library selected for this repository at the time this node
 * was constructed, `puppeteer-core` 25.12.0
 * (`packages/puppeteer-core/src/revisions.ts`,
 * `PUPPETEER_REVISIONS.chrome = "154.0.8037.57"`; verified against
 * <https://raw.githubusercontent.com/puppeteer/puppeteer/puppeteer-v25.12.0/packages/puppeteer-core/src/revisions.ts>).
 * `puppeteer-core` deliberately does not download browsers on install; the
 * exact pinned build is fetched on demand via `@puppeteer/browsers` with this
 * same lock value:
 *   `pnpm exec puppeteer browsers install chrome@154.0.8037.57`
 * (equivalently `install({ browser: Browser.CHROME, buildId:
 * LOCKED_CHROME_VERSION, cacheDir })`). The browser launch then resolves the
 * executable with `computeExecutablePath` using the same build id, so the
 * binary that runs and the constant asserted here cannot silently diverge.
 *
 * Upgrade procedure (deliberate and auditable):
 *   1. Bump the `puppeteer-core`/`@puppeteer/browsers` dependencies and re-read
 *      the pinned Chromium build from `packages/puppeteer-core`
 *      `PUPPETEER_REVISIONS.chrome`.
 *   2. Update `LOCKED_CHROME_VERSION` here to that value.
 *   3. Update the expectations in the unit tests and the integration evidence.
 *   4. Land the change through the normal Implementation/Proof two-commit cycle
 *      (`docs/construction/PROOF_PROTOCOL.md`). Never let an automated tool bump
 *      this silently.
 *
 * Locking is the default and only behavior: there is no opt-out flag and no
 * runtime lookup of a "recommended" version. Version drift is a hard failure,
 * not a warning — a divergent engine can silently produce untrustworthy render
 * results (see `docs/construction/N04-browser-runtime/N04-07-chrome-version-lock-policy.md`
 * §8).
 */

/**
 * The single Chrome/Chromium build pinned for all headless rendering paths.
 *
 * See the file header for the selection basis and the upgrade procedure.
 */
export const LOCKED_CHROME_VERSION = "154.0.8037.57";

/** Result of comparing a browser-reported version against the locked version. */
export interface ChromeVersionVerification {
  /** `true` only when the reported version equals the locked version. */
  readonly matches: boolean;
  /** The locked version (`getLockedChromeVersion()`). */
  readonly expected: string;
  /** The normalized numeric version extracted from the reported string. */
  readonly actual: string;
}

/** Raised by {@link assertChromeVersionLocked} when the browser version is not locked. */
export class ChromeVersionLockError extends Error {
  readonly expected: string;
  readonly actual: string;

  constructor(expected: string, actual: string, reportedVersion: string) {
    const reportedSuffix = reportedVersion === actual ? "" : ` (reported as "${reportedVersion}")`;
    super(
      `Chrome version lock violation: expected ${expected}, got ${actual}${reportedSuffix}. ` +
        "Headless rendering must use the pinned Chrome build to avoid determinism drift; " +
        "upgrade the lock deliberately via LOCKED_CHROME_VERSION in " +
        "packages/renderer-canvas/src/chrome-version-lock/policy.ts.",
    );
    this.name = "ChromeVersionLockError";
    this.expected = expected;
    this.actual = actual;
  }
}

/**
 * Extract the numeric dotted version from a browser-reported version string.
 *
 * `Browser.version()` (puppeteer) reports a product-prefixed string such as
 * `"HeadlessChrome/154.0.8037.57"`; the lock compares the numeric version part.
 * A plain version string (`"154.0.8037.57"`) is returned unchanged.
 */
export function normalizeChromeVersion(reportedVersion: string): string {
  const trimmed = reportedVersion.trim();
  const slashIndex = trimmed.indexOf("/");
  const candidate = slashIndex >= 0 ? trimmed.slice(slashIndex + 1) : trimmed;
  const match = /^\d+(?:\.\d+)*/.exec(candidate);
  return match === null ? candidate : match[0];
}

/** Return the Chrome/Chromium version pinned by this policy. */
export function getLockedChromeVersion(): string {
  return LOCKED_CHROME_VERSION;
}

/** Compare a browser-reported version against the locked version without throwing. */
export function verifyChromeVersion(actualVersion: string): ChromeVersionVerification {
  const expected = getLockedChromeVersion();
  const actual = normalizeChromeVersion(actualVersion);
  return { matches: actual === expected, expected, actual };
}

/**
 * Assert, at headless browser startup, that the launched browser matches the
 * locked version; throw {@link ChromeVersionLockError} on any mismatch.
 *
 * This is the integration point for renderer startup paths (N04-05/N04-06): the
 * lock is enforced by default, so a drifting browser aborts the render rather
 * than silently producing untrustworthy output.
 */
export function assertChromeVersionLocked(actualVersion: string): void {
  const result = verifyChromeVersion(actualVersion);
  if (!result.matches) {
    throw new ChromeVersionLockError(result.expected, result.actual, actualVersion);
  }
}
