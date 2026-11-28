// N02-04 CAS-lite content addressing — derived cache key tests.
//
// Covers node document §10 (stability + sensitivity) and §11.1/§11.2. The point
// of the sensitivity matrix is to prove every AI-11 component actually
// participates: a component that is nominally frozen but silently ignored would
// produce equal keys and false cache hits.
import { describe, expect, it } from "vitest";
import {
  canonicalizeDerivedCacheKey,
  computeDerivedCacheKey,
  type DerivedCacheKeyInput,
} from "./cas/derived-cache-key.js";

const HASH = (hex: string): string => `sha256:${hex.repeat(64).slice(0, 64)}`;

const BASE_INPUT: DerivedCacheKeyInput = {
  renderedInputs: {
    assetHashes: [HASH("a"), HASH("b")],
    rendererDocumentHash: HASH("c"),
    projectRevisionHash: HASH("d"),
    capabilityParamsHashes: [HASH("e")],
  },
  rendererId: "canvas",
  rendererVersion: "0.4.0",
  toolchainVersion: "node-22/chromium-130/puppeteer-23",
  params: { fps: 30, width: 1920, height: 1080, frameRange: [0, 89], codec: "h264" },
  seed: 42,
};

describe("N02-04 derived cache key", () => {
  it("§11.1 / §10: identical values in a different construction order produce the same key", () => {
    const reordered: DerivedCacheKeyInput = {
      seed: 42,
      params: { codec: "h264", frameRange: [0, 89], height: 1080, width: 1920, fps: 30 },
      toolchainVersion: "node-22/chromium-130/puppeteer-23",
      rendererVersion: "0.4.0",
      rendererId: "canvas",
      renderedInputs: {
        capabilityParamsHashes: [HASH("e")],
        projectRevisionHash: HASH("d"),
        rendererDocumentHash: HASH("c"),
        assetHashes: [HASH("a"), HASH("b")],
      },
    };

    expect(computeDerivedCacheKey(BASE_INPUT)).toBe(computeDerivedCacheKey(reordered));
    expect(canonicalizeDerivedCacheKey(BASE_INPUT)).toBe(canonicalizeDerivedCacheKey(reordered));
    expect(computeDerivedCacheKey(BASE_INPUT)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("§11.2 / §10: changing rendererVersion changes the key", () => {
    expect(computeDerivedCacheKey({ ...BASE_INPUT, rendererVersion: "0.4.1" })).not.toBe(
      computeDerivedCacheKey(BASE_INPUT),
    );
  });

  it("§10 / AI-11: changing each remaining component changes the key", () => {
    const base = computeDerivedCacheKey(BASE_INPUT);
    const variants: Record<string, DerivedCacheKeyInput> = {
      rendererId: { ...BASE_INPUT, rendererId: "remotion" },
      toolchainVersion: { ...BASE_INPUT, toolchainVersion: "node-24/chromium-140/puppeteer-24" },
      seed: { ...BASE_INPUT, seed: 43 },
      params: { ...BASE_INPUT, params: { ...BASE_INPUT.params, fps: 60 } },
      assetHashes: {
        ...BASE_INPUT,
        renderedInputs: { ...BASE_INPUT.renderedInputs, assetHashes: [HASH("a"), HASH("f")] },
      },
      rendererDocumentHash: {
        ...BASE_INPUT,
        renderedInputs: { ...BASE_INPUT.renderedInputs, rendererDocumentHash: HASH("f") },
      },
      projectRevisionHash: {
        ...BASE_INPUT,
        renderedInputs: { ...BASE_INPUT.renderedInputs, projectRevisionHash: HASH("f") },
      },
      capabilityParamsHashes: {
        ...BASE_INPUT,
        renderedInputs: { ...BASE_INPUT.renderedInputs, capabilityParamsHashes: [HASH("f")] },
      },
    };

    for (const [component, variant] of Object.entries(variants)) {
      expect(computeDerivedCacheKey(variant), `component ${component} must affect the key`).not.toBe(
        base,
      );
    }
  });

  it("§6.4: the key is a sha256 handle and the canonical form is deterministic JSON", () => {
    expect(canonicalizeDerivedCacheKey(BASE_INPUT)).toBe(canonicalizeDerivedCacheKey(BASE_INPUT));
    expect(() => JSON.parse(canonicalizeDerivedCacheKey(BASE_INPUT))).not.toThrow();
  });
});
