// N05-01-FIX-01-R3 — renderer adapter output-kind enforcement boundary.
//
// The R2 fix narrowed `RendererAdapter`'s method return types and *offered* an
// opt-in `enforceAdapterOutputKinds` wrapper, but nothing in the repository
// forced a consumer to use it: a foreign JS adapter that never crossed a
// type-checked boundary still passed `checkRendererAdapterConformance`
// ({ ok: true }) and its `renderStill` could hand back a `frames` output.
//
// These tests enumerate the public entries of `@motion/core/renderer-adapter`
// and assert that an UNWRAPPED foreign adapter (structural shape only, wrong
// output kinds) is rejected at every entry that yields or trusts an adapter:
//   - the conformance/selection trust gate (`checkRendererAdapterConformance`,
//     `assertRendererAdapterConformance`) must NOT report it conformant;
//   - the single access entry (`resolveRendererAdapter`) must harden every
//     render method so a wrong-kind output is refused with a structured
//     `RendererAdapterOutputKindError` / diagnostic, never returned;
//   - a correct adapter resolved through the same entry passes unchanged.
import { describe, expect, it } from "vitest";

import {
  DEFAULT_PREVIEW_MODE,
  RendererAdapterEnforcementError,
  RendererAdapterOutputKindError,
  assertRendererAdapterConformance,
  checkRendererAdapterConformance,
  isKindEnforcedAdapter,
  isRendererAdapter,
  resolveRendererAdapter,
  referenceEligibleFor,
  type AdapterCapabilities,
  type AdapterRenderParams,
  type ContentHash,
  type RendererAdapter,
} from "./index.js";

const ZERO_HASH = `sha256:${"0".repeat(64)}` as ContentHash;

const CONFIG = { fps: 30, durationInFrames: 90, width: 1920, height: 1080 };

function baseParams(): AdapterRenderParams {
  return { config: CONFIG, seed: "test-seed" };
}

/**
 * A foreign adapter that satisfies {@link RendererAdapter} structurally and
 * declares honest capabilities, but whose render methods resolve to the WRONG
 * `AdapterOutput` variant. It is cast as an unknown JS boundary value so the
 * test models exactly the unwrapped-package scenario the review flagged.
 */
function createWrongKindForeignAdapter(): RendererAdapter {
  const capabilities: AdapterCapabilities = { still: true, range: true, video: false };
  return {
    rendererId: "foreign-wrong-kind",
    rendererVersion: "0.0.0",
    capabilities,
    async renderStill(frame: number): Promise<unknown> {
      const preview_mode = DEFAULT_PREVIEW_MODE;
      return {
        kind: "frames",
        rendererId: "foreign-wrong-kind",
        rendererVersion: "0.0.0",
        preview_mode,
        reference_eligible: referenceEligibleFor(preview_mode),
        diagnostics: [],
        startFrame: frame,
        endFrame: frame + 1,
        frames: [],
      };
    },
    async renderRange(): Promise<unknown> {
      const preview_mode = DEFAULT_PREVIEW_MODE;
      return {
        kind: "still",
        rendererId: "foreign-wrong-kind",
        rendererVersion: "0.0.0",
        preview_mode,
        reference_eligible: referenceEligibleFor(preview_mode),
        diagnostics: [],
        frame: 0,
        contentHash: ZERO_HASH,
        format: "png",
      };
    },
  } as unknown as RendererAdapter;
}

/** A structurally valid, correct-kind foreign adapter (still cross-boundary). */
function createCorrectForeignAdapter(): RendererAdapter {
  const capabilities: AdapterCapabilities = { still: true, range: true, video: false };
  return {
    rendererId: "foreign-correct",
    rendererVersion: "0.0.0",
    capabilities,
    async renderStill(frame: number): Promise<unknown> {
      const preview_mode = DEFAULT_PREVIEW_MODE;
      return {
        kind: "still",
        rendererId: "foreign-correct",
        rendererVersion: "0.0.0",
        preview_mode,
        reference_eligible: referenceEligibleFor(preview_mode),
        diagnostics: [],
        frame,
        contentHash: ZERO_HASH,
        format: "png",
      };
    },
    async renderRange(startFrame: number, endFrame: number): Promise<unknown> {
      const preview_mode = DEFAULT_PREVIEW_MODE;
      return {
        kind: "frames",
        rendererId: "foreign-correct",
        rendererVersion: "0.0.0",
        preview_mode,
        reference_eligible: referenceEligibleFor(preview_mode),
        diagnostics: [],
        startFrame,
        endFrame,
        frames: [],
      };
    },
  } as unknown as RendererAdapter;
}

describe("N05-01-FIX-01-R3 output-kind enforcement boundary", () => {
  it("rejects an unwrapped wrong-kind foreign adapter at the conformance trust gate", () => {
    const foreign = createWrongKindForeignAdapter();
    expect(isRendererAdapter(foreign)).toBe(true);
    const result = checkRendererAdapterConformance(foreign);
    expect(result.ok).toBe(false);
    expect(result.outputKindEnforced).toBe(false);
  });

  it("rejects an unwrapped adapter through the throwing conformance gate", () => {
    const foreign = createWrongKindForeignAdapter();
    expect(() => assertRendererAdapterConformance(foreign)).toThrow(
      RendererAdapterEnforcementError,
    );
    expect(() => assertRendererAdapterConformance(foreign)).toThrow(
      /obtain it through resolveRendererAdapter/,
    );
  });

  it("refuses a wrong-kind renderStill output through the single access entry", async () => {
    const resolved = resolveRendererAdapter(createWrongKindForeignAdapter());
    await expect(resolved.renderStill(0, baseParams())).rejects.toThrow(
      RendererAdapterOutputKindError,
    );
  });

  it("refuses a wrong-kind renderRange output through the single access entry", async () => {
    const resolved = resolveRendererAdapter(createWrongKindForeignAdapter());
    await expect(resolved.renderRange(0, 3, baseParams())).rejects.toThrow(
      RendererAdapterOutputKindError,
    );
  });

  it("maps the wrong-kind rejection to a structured diagnostic envelope", async () => {
    const resolved = resolveRendererAdapter(createWrongKindForeignAdapter());
    await expect(resolved.renderStill(0, baseParams())).rejects.toMatchObject({
      name: "RendererAdapterOutputKindError",
      mode: "still",
      expected: "still",
      received: "frames",
      diagnostic: {
        phase: "capture",
        severity: "error",
        code: "RENDERER_ADAPTER_OUTPUT_KIND_MISMATCH",
      },
    });
  });

  it("resolves a correct-kind adapter through the entry and reports it conformant", async () => {
    const resolved = resolveRendererAdapter(createCorrectForeignAdapter());
    expect(isKindEnforcedAdapter(resolved)).toBe(true);
    expect(checkRendererAdapterConformance(resolved).ok).toBe(true);
    const still = await resolved.renderStill(4, baseParams());
    expect(still.kind).toBe("still");
    const frames = await resolved.renderRange(0, 2, baseParams());
    expect(frames.kind).toBe("frames");
  });

  it("treats a raw (unresolved) adapter as non-conformant even with correct kinds", () => {
    const raw = createCorrectForeignAdapter();
    expect(checkRendererAdapterConformance(raw).ok).toBe(false);
    expect(isKindEnforcedAdapter(raw)).toBe(false);
  });

  it("rejects a false capability declaration at the access entry", () => {
    const foreign = {
      ...createCorrectForeignAdapter(),
      capabilities: { still: false, range: true, video: false },
    } as unknown as RendererAdapter;
    expect(() => resolveRendererAdapter(foreign)).toThrow(/capability declaration does not match/);
  });

  it("rejects a non-adapter value at the access entry", () => {
    expect(() => resolveRendererAdapter({ rendererId: "x" })).toThrow(TypeError);
    expect(() => resolveRendererAdapter(null)).toThrow(TypeError);
  });

  it("is idempotent for an already-enforced adapter", () => {
    const resolved = resolveRendererAdapter(createCorrectForeignAdapter());
    expect(resolveRendererAdapter(resolved)).toBe(resolved);
  });
});
