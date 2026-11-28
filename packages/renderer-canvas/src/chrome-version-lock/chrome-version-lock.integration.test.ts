// N04-07 Chrome Version Lock Policy — conditional integration test.
//
// Node document §10 requires an integration test "若可行，取决于测试环境是否能实际
// 启动 headless 浏览器": launch the pinned headless browser, read the real
// version it reports, and assert it against the lock. The pinned build is
// resolved from the `@puppeteer/browsers` cache using exactly the locked build
// id; when that build has not been downloaded (e.g. a fresh CI checkout that
// never ran the explicit install command), the suite is reported as skipped
// rather than silently passing, and the environment difference is recorded in
// the node's Construction Record (see
// `docs/construction/N04-browser-runtime/N04-07-chrome-version-lock-policy.md`
// §11 acceptance criterion 4).
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertChromeVersionLocked, getLockedChromeVersion } from "./policy.js";

// Default puppeteer browser cache location (see Puppeteer configuration docs);
// the pinned build is installed here by:
//   pnpm exec puppeteer browsers install chrome@<LOCKED_CHROME_VERSION>
const PUPPETEER_CACHE_DIR = join(homedir(), ".cache", "puppeteer");

async function resolveInstalledChrome(): Promise<string | null> {
  try {
    const { Browser, computeExecutablePath } = await import("@puppeteer/browsers");
    const executable = computeExecutablePath({
      cacheDir: PUPPETEER_CACHE_DIR,
      browser: Browser.CHROME,
      buildId: getLockedChromeVersion(),
    });
    return existsSync(executable) ? executable : null;
  } catch {
    return null;
  }
}

const installedChrome = await resolveInstalledChrome();
const integrationSuite = installedChrome === null ? describe.skip : describe;

integrationSuite("N04-07 chrome-version-lock integration (real headless browser)", () => {
  it("launches the pinned headless Chrome and its reported version matches the lock", async () => {
    const { default: puppeteer } = await import("puppeteer-core");
    const browser = await puppeteer.launch({
      headless: true,
      ...(installedChrome === null ? {} : { executablePath: installedChrome }),
    });
    try {
      const reported = await browser.version();
      // Non-silent evidence: a throw here means the pinned browser and the lock
      // have diverged and the mismatch must be recorded / fixed explicitly.
      expect(() => assertChromeVersionLocked(reported)).not.toThrow();
      expect(reported).toContain(getLockedChromeVersion());
    } finally {
      await browser.close();
    }
  }, 120_000);
});
