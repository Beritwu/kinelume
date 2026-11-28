// N04-08 browser-runtime-test-harness — N04 major-node-level end-to-end suite.
//
// Source of truth:
//   - docs/construction/N04-browser-runtime/N04-08-browser-runtime-test-harness.md
//     §6.2 (end-to-end determinism regression against a committed golden
//     baseline), §6.3 (real-failure-path diagnostic envelope coverage), §10
//     (this suite is the deliverable), §11 (acceptance criteria).
//   - docs/construction/PROOF_PROTOCOL.md §3 renderer-class evidence (Code +
//     Test + rendered-artifact + frame-evidence).
//
// This suite composes the N04-01..07 implementations rather than re-testing any
// single one: it renders one fixed scene through the N04-05 still path and the
// N04-06 range path on the N04-07 pinned browser, hashes the PNG bytes with the
// N04-03 canonical form, and compares against the committed golden baseline.
// Rendered PNGs are written to the OS temp dir (outside git, PROOF_PROTOCOL §5)
// and referenced by content hash in the node proof.
//
// The test launches a fresh headless browser per render (the N04-05/N04-06
// conservative strategy), so two in-process calls are two independent browser
// processes; identical hashes therefore prove cross-process determinism.

import { existsSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { Browser, computeExecutablePath } from "@puppeteer/browsers";
import puppeteer from "puppeteer-core";
import { describe, expect, it } from "vitest";

import {
  isValidAssetReference,
  type AssetReference,
  type AssetResolver,
} from "@motion/browser-runtime/asset-reference";
import { isValidDiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";

// N04-03's test-only fixture is deliberately absent from the public
// `@motion/browser-runtime/asset-reference` barrel, so the harness reaches it by
// path. It is the same module the contract's own tests import; no production
// export is widened for this regression.
import {
  AssetNotFoundError,
  InMemoryAssetResolver,
} from "../../browser-runtime/src/asset-reference/testing/in-memory-asset-resolver.js";

import {
  assertChromeVersionLocked,
  LOCKED_CHROME_VERSION,
} from "../src/chrome-version-lock/index.js";
import { renderRange, RANGE_RENDER_DIAGNOSTIC_CODES } from "../src/range-render.js";
import { registerCanvasScene } from "../src/scene-source-gate.js";
import { renderStill, STILL_RENDER_DIAGNOSTIC_CODES } from "../src/still-render.js";
import {
  N04_E2E_CONFIG,
  N04_E2E_RANGE,
  N04_E2E_SEED,
  N04_E2E_STILL_FRAME,
  fixedRectScene,
} from "./fixtures/fixed-rect-scene.js";
import {
  GOLDEN_RANGE_CONTENT_HASHES,
  GOLDEN_STILL_CONTENT_HASH,
} from "./fixtures/golden-hashes.js";

const BROWSER_TIMEOUT_MS = 300_000;

// Default Puppeteer browser cache (see the Puppeteer configuration docs); the
// N04-07 pinned build is installed there by:
//   pnpm exec puppeteer browsers install chrome@<LOCKED_CHROME_VERSION>
const PUPPETEER_CACHE_DIR = join(homedir(), ".cache", "puppeteer");

// Self-contained scene that throws for exactly the addressed frame, used to
// drive a real N04-05 failure path (node §11.3 evidence).
const throwingScene = registerCanvasScene((): void => {
  throw new Error("N04-08 deliberate scene failure");
});

// Self-contained scene that never returns, used to drive the N04-05 wall-clock
// timeout failure path (node §11.3 evidence).
const hangingScene = registerCanvasScene((): void => {
  for (;;) {
    void 0;
  }
});

function artifactPath(name: string): string {
  return join(tmpdir(), name);
}

describe("N04-08 end-to-end determinism (§11.1, §11.2)", () => {
  it(
    "§11.1 fixed seed+frame: two independent renderStill runs match each other and the golden hash",
    async () => {
      const first = await renderStill(fixedRectScene, N04_E2E_STILL_FRAME, N04_E2E_CONFIG, {
        seed: N04_E2E_SEED,
      });
      const second = await renderStill(fixedRectScene, N04_E2E_STILL_FRAME, N04_E2E_CONFIG, {
        seed: N04_E2E_SEED,
      });

      expect(first.diagnostics).toEqual([]);
      expect(second.diagnostics).toEqual([]);
      expect(first.contentHash).toBe(second.contentHash);
      expect(first.contentHash).toBe(GOLDEN_STILL_CONTENT_HASH);
      expect(first.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(first.imageBytes.equals(second.imageBytes)).toBe(true);

      // Real PNG rendered artifact: signature + IHDR dimensions.
      expect(first.imageBytes.subarray(1, 4).toString("latin1")).toBe("PNG");
      expect(first.imageBytes.readUInt32BE(16)).toBe(N04_E2E_CONFIG.width);
      expect(first.imageBytes.readUInt32BE(20)).toBe(N04_E2E_CONFIG.height);

      writeFileSync(artifactPath(`N04-08-still-frame${N04_E2E_STILL_FRAME}.png`), first.imageBytes);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "§11.2 fixed seed+range: renderRange matches the committed golden hash sequence item-by-item",
    async () => {
      const expectedLength = N04_E2E_RANGE.endFrame - N04_E2E_RANGE.startFrame;
      expect(GOLDEN_RANGE_CONTENT_HASHES.length).toBe(expectedLength);

      const result = await renderRange(fixedRectScene, N04_E2E_RANGE, N04_E2E_CONFIG, {
        seed: N04_E2E_SEED,
      });

      expect(result.diagnostics).toEqual([]);
      expect(result.frames.length).toBe(expectedLength);

      const actualHashes = result.frames.map((frame) => frame.contentHash);
      expect(actualHashes).toEqual([...GOLDEN_RANGE_CONTENT_HASHES]);
      // A frame-dependent scene must not collapse distinct frames to one hash.
      expect(new Set(actualHashes).size).toBe(expectedLength);

      result.frames.forEach((frame, index) => {
        expect(frame.frame).toBe(N04_E2E_RANGE.startFrame + index);
        expect(frame.diagnostics).toEqual([]);
        expect(frame.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(frame.imageBytes.subarray(1, 4).toString("latin1")).toBe("PNG");
        expect(frame.imageBytes.readUInt32BE(16)).toBe(N04_E2E_CONFIG.width);
        expect(frame.imageBytes.readUInt32BE(20)).toBe(N04_E2E_CONFIG.height);
        writeFileSync(artifactPath(`N04-08-range-frame${index}.png`), frame.imageBytes);
      });
    },
    BROWSER_TIMEOUT_MS,
  );
});

describe("N04-08 diagnostic envelope coverage from real failure paths (§11.3)", () => {
  it(
    "every envelope emitted by N04-05/N04-06 failure paths satisfies isValidDiagnosticEnvelope",
    async () => {
      const samples: { label: string; envelope: unknown }[] = [];
      const collect = (label: string, envelopes: readonly unknown[]): void => {
        for (const envelope of envelopes) {
          samples.push({ label, envelope });
        }
      };

      // N04-05 asset-resolution failure path (no browser launched).
      const missingAsset: AssetReference = {
        contentHash: "sha256:deadbeef",
        mimeType: "image/png",
        sizeBytes: 4,
      };
      const failingResolver: AssetResolver = {
        resolve: () => Promise.reject(new Error("N04-08 deliberate asset miss")),
      };
      const assetFailure = await renderStill(fixedRectScene, N04_E2E_STILL_FRAME, N04_E2E_CONFIG, {
        seed: N04_E2E_SEED,
        assets: new Map([["logo", missingAsset]]),
        assetResolver: failingResolver,
      });
      expect(assetFailure.imageBytes.length).toBe(0);
      collect("still/asset", assetFailure.diagnostics);

      // N04-05 scene-execution failure path.
      const sceneFailure = await renderStill(throwingScene, 0, N04_E2E_CONFIG, {
        seed: N04_E2E_SEED,
      });
      expect(sceneFailure.imageBytes.length).toBe(0);
      collect("still/scene", sceneFailure.diagnostics);

      // N04-05 wall-clock timeout failure path.
      const timeoutFailure = await renderStill(hangingScene, 0, N04_E2E_CONFIG, {
        seed: N04_E2E_SEED,
        timeoutMs: 3000,
      });
      expect(timeoutFailure.diagnostics.some((d) => d.code === "STILL_RENDER_TIMEOUT")).toBe(true);
      collect("still/timeout", timeoutFailure.diagnostics);

      // N04-06 invalid-interval failure path (no browser launched).
      const rangeFailure = await renderRange(
        fixedRectScene,
        { startFrame: 5, endFrame: 3 },
        N04_E2E_CONFIG,
        { seed: N04_E2E_SEED },
      );
      expect(rangeFailure.frames).toEqual([]);
      expect(
        rangeFailure.diagnostics.some(
          (d) => d.code === RANGE_RENDER_DIAGNOSTIC_CODES.INVALID_RANGE,
        ),
      ).toBe(true);
      collect("range/invalid", rangeFailure.diagnostics);

      // The suite must actually have gathered envelopes from every path.
      expect(samples.length).toBeGreaterThanOrEqual(4);

      for (const sample of samples) {
        expect(
          isValidDiagnosticEnvelope(sample.envelope),
          `${sample.label} envelope must validate`,
        ).toBe(true);
      }
    },
    BROWSER_TIMEOUT_MS,
  );
});

// N04-08 asset negative-path regression (FIX-02).
//
// The §11.3 case above drives the asset failure path with a synthetic resolver
// that rejects a bare Error and never feeds a malformed reference through
// `renderStill`. This block closes that gap using the real N04-03 test fixture:
// an unregistered `contentHash` is rejected distinguishably as
// `AssetNotFoundError`, and malformed references fail N04-03 runtime validation
// before any resolver call. Both must surface as a `phase: "asset"` diagnostic
// carrying a valid envelope and produce zero image bytes. No browser is
// launched on either path, so these cases are fast and environment-independent.
const N04_E2E_UNREGISTERED_ASSET: AssetReference = {
  contentHash: `sha256:${"c".repeat(64)}`,
  mimeType: "image/png",
  sizeBytes: 12,
};

const N04_E2E_INVALID_ASSET_REFERENCES: readonly {
  readonly label: string;
  readonly reference: AssetReference;
}[] = [
  {
    label: "contentHash without the sha256: prefix",
    reference: {
      contentHash: "not-sha256:abcd",
      mimeType: "image/png",
      sizeBytes: 12,
    },
  },
  {
    label: "mimeType without a type/subtype separator",
    reference: {
      contentHash: `sha256:${"d".repeat(64)}`,
      mimeType: "image",
      sizeBytes: 12,
    },
  },
  {
    label: "negative sizeBytes",
    reference: {
      contentHash: `sha256:${"e".repeat(64)}`,
      mimeType: "image/png",
      sizeBytes: -1,
    },
  },
];

describe("N04-08 asset negative-path regression (FIX-02)", () => {
  it(
    "an unregistered contentHash rejects as AssetNotFoundError and renderStill reports it on the phase:asset path",
    async () => {
      const resolver = new InMemoryAssetResolver();

      await expect(resolver.resolve(N04_E2E_UNREGISTERED_ASSET)).rejects.toBeInstanceOf(
        AssetNotFoundError,
      );

      const result = await renderStill(fixedRectScene, N04_E2E_STILL_FRAME, N04_E2E_CONFIG, {
        seed: N04_E2E_SEED,
        assets: new Map([["logo", N04_E2E_UNREGISTERED_ASSET]]),
        assetResolver: resolver,
      });

      expect(result.imageBytes.length).toBe(0);
      expect(result.diagnostics.length).toBe(1);
      const [diagnostic] = result.diagnostics;
      expect(diagnostic?.phase).toBe("asset");
      expect(diagnostic?.code).toBe(STILL_RENDER_DIAGNOSTIC_CODES.ASSET_RESOLUTION_FAILED);
      expect(diagnostic?.message).toContain("No asset registered for content hash");
      for (const envelope of result.diagnostics) {
        expect(isValidDiagnosticEnvelope(envelope)).toBe(true);
      }
    },
    BROWSER_TIMEOUT_MS,
  );

  it.each(N04_E2E_INVALID_ASSET_REFERENCES)(
    "a malformed AssetReference ($label) is rejected on the phase:asset path with zero image bytes",
    async ({ reference }) => {
      // Precondition: the fixture really is invalid per the N04-03 contract.
      expect(isValidAssetReference(reference)).toBe(false);

      const result = await renderStill(fixedRectScene, N04_E2E_STILL_FRAME, N04_E2E_CONFIG, {
        seed: N04_E2E_SEED,
        assets: new Map([["logo", reference]]),
        assetResolver: new InMemoryAssetResolver(),
      });

      expect(result.imageBytes.length).toBe(0);
      expect(result.diagnostics.length).toBe(1);
      const [diagnostic] = result.diagnostics;
      expect(diagnostic?.phase).toBe("asset");
      expect(diagnostic?.code).toBe(STILL_RENDER_DIAGNOSTIC_CODES.ASSET_RESOLUTION_FAILED);
      expect(isValidDiagnosticEnvelope(diagnostic)).toBe(true);
    },
    BROWSER_TIMEOUT_MS,
  );
});

// N04-08 §12 / known-limit 1: the golden hashes above are only meaningful on the
// exact N04-07 pinned Chrome build, so the golden suite binds to that lock
// explicitly and WITHOUT a silent skip — a host missing the pinned build fails
// here rather than letting the hashes pass against an unknown engine. The N04-07
// integration suite may skip on a cache miss; this assertion is deliberately
// unconditional.
describe("N04-08 locked-Chrome binding (§12, no silent skip)", () => {
  it(
    "the N04-07 locked build is installed and the binary at that exact build id passes the version lock",
    async () => {
      const executablePath = computeExecutablePath({
        cacheDir: PUPPETEER_CACHE_DIR,
        browser: Browser.CHROME,
        buildId: LOCKED_CHROME_VERSION,
      });

      expect(
        existsSync(executablePath),
        `locked Chrome ${LOCKED_CHROME_VERSION} is not installed at ${executablePath}; ` +
          `run \`pnpm exec puppeteer browsers install chrome@${LOCKED_CHROME_VERSION}\``,
      ).toBe(true);

      const browser = await puppeteer.launch({ headless: true, executablePath });
      try {
        const reported = await browser.version();
        // The same fail-closed lock check the render path runs
        // (still-render.ts: launch -> version() -> assertChromeVersionLocked) is
        // asserted here on the real pinned binary, plus a literal match on the
        // locked constant so the golden suite can never drift from N04-07.
        expect(() => assertChromeVersionLocked(reported)).not.toThrow();
        expect(reported).toContain(LOCKED_CHROME_VERSION);
      } finally {
        await browser.close();
      }
    },
    BROWSER_TIMEOUT_MS,
  );
});
