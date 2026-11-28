// N05-01 Renderer Adapter Interface — unit tests
// (node doc §10 Tests Required, §11 Acceptance Criteria).
//
// Covers:
//   - a mock adapter implements `RendererAdapter` (compile-time + runtime),
//   - `renderStill`/`renderRange` outputs carry `preview_mode`/`reference_eligible`
//     with AI-06 semantics,
//   - capability declarations must match implemented methods (no false claims),
//   - the `AdapterOutput` discriminant + content-addressed refs validate,
//   - adapter output links to the N02-01 `RendererBinding` entity.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  DEFAULT_PREVIEW_MODE,
  RendererAdapterConformanceError,
  assertAdapterCapabilitiesMatchImplementation,
  assertRendererAdapterConformance,
  capabilityMismatches,
  checkRendererAdapterConformance,
  createRendererBindingFromAdapter,
  implementedCapabilities,
  isAdapterOutput,
  isKindEnforcedAdapter,
  isRendererAdapter,
  referenceEligibleFor,
  resolveRendererAdapter,
  validatePreviewMode,
  type AdapterCapabilities,
  type AdapterRenderParams,
  type ContentHash,
  type FramesAdapterOutput,
  type RendererAdapter,
  type StillAdapterOutput,
  type VideoAdapterOutput,
} from "./index.js";

const ZERO_HASH = `sha256:${"0".repeat(64)}` as ContentHash;

const CONFIG = { fps: 30, durationInFrames: 90, width: 1920, height: 1080 };

function baseParams(overrides: Partial<AdapterRenderParams> = {}): AdapterRenderParams {
  return { config: CONFIG, seed: "test-seed", ...overrides };
}

/** A deliberately simple in-memory adapter used as the conformance subject. */
function createMockAdapter(
  capabilities: AdapterCapabilities = { still: true, range: true, video: false },
): RendererAdapter {
  const rendererId = "mock";
  const rendererVersion = "1.0.0";
  return {
    rendererId,
    rendererVersion,
    capabilities,
    async renderStill(frame, params): Promise<StillAdapterOutput> {
      const preview_mode = params.preview_mode ?? DEFAULT_PREVIEW_MODE;
      return {
        kind: "still",
        rendererId,
        rendererVersion,
        preview_mode,
        reference_eligible: referenceEligibleFor(preview_mode),
        diagnostics: [],
        frame,
        contentHash: ZERO_HASH,
        format: "png",
      };
    },
    async renderRange(startFrame, endFrame, params): Promise<FramesAdapterOutput> {
      const preview_mode = params.preview_mode ?? DEFAULT_PREVIEW_MODE;
      return {
        kind: "frames",
        rendererId,
        rendererVersion,
        preview_mode,
        reference_eligible: referenceEligibleFor(preview_mode),
        diagnostics: [],
        startFrame,
        endFrame,
        frames: [
          { frame: startFrame, contentHash: ZERO_HASH, format: "png", diagnostics: [] },
        ],
      };
    },
  };
}

describe("RendererAdapter contract (mock implementation)", () => {
  it("is structurally a RendererAdapter and passes capability conformance", () => {
    const adapter: RendererAdapter = createMockAdapter();
    expect(isRendererAdapter(adapter)).toBe(true);
    expect(() => assertAdapterCapabilitiesMatchImplementation(adapter)).not.toThrow();
  });

  it("only reports conformance after passing through the kind-enforcing access entry", () => {
    const raw: RendererAdapter = createMockAdapter();
    expect(checkRendererAdapterConformance(raw)).toEqual({
      ok: false,
      mismatches: [],
      outputKindEnforced: false,
    });
    const adapter = resolveRendererAdapter(raw);
    expect(isKindEnforcedAdapter(adapter)).toBe(true);
    expect(() => assertRendererAdapterConformance(adapter)).not.toThrow();
    expect(checkRendererAdapterConformance(adapter)).toEqual({
      ok: true,
      mismatches: [],
      outputKindEnforced: true,
    });
  });

  it("renderStill output carries AI-06 preview_mode/reference_eligible", async () => {
    const adapter = createMockAdapter();
    const output = await adapter.renderStill(7, baseParams());
    expect(isAdapterOutput(output)).toBe(true);
    expect(output.kind).toBe("still");
    expect(output.preview_mode).toBe("same_pipeline_lowq");
    expect(output.reference_eligible).toBe(true);
    if (output.kind === "still") {
      expect(output.frame).toBe(7);
      expect(output.contentHash).toBe(ZERO_HASH);
    }
  });

  it("marks approximate_live previews as NOT reference_eligible (FB-4)", async () => {
    const adapter = createMockAdapter();
    const output = await adapter.renderStill(0, baseParams({ preview_mode: "approximate_live" }));
    expect(output.preview_mode).toBe("approximate_live");
    expect(output.reference_eligible).toBe(false);
  });

  it("renderRange output is a frames variant over the requested interval", async () => {
    const adapter = createMockAdapter();
    const output = await adapter.renderRange(0, 5, baseParams({ preview_mode: "same_backend_lowres" }));
    expect(output.kind).toBe("frames");
    expect(output.preview_mode).toBe("same_backend_lowres");
    expect(output.reference_eligible).toBe(true);
    if (output.kind === "frames") {
      expect(output.startFrame).toBe(0);
      expect(output.endFrame).toBe(5);
      expect(output.frames[0]?.frame).toBe(0);
      expect(output.frames[0]?.contentHash).toBe(ZERO_HASH);
    }
  });
});

describe("capability declaration matches implementation (no false claims)", () => {
  it("detects a false `still: false` on an adapter that implements renderStill", () => {
    const adapter = createMockAdapter({ still: false, range: true, video: false });
    const mismatches = capabilityMismatches(adapter);
    expect(mismatches.map((m) => m.capability)).toContain("still");
    expect(() => assertAdapterCapabilitiesMatchImplementation(adapter)).toThrow(
      RendererAdapterConformanceError,
    );
  });

  it("detects a false `video: true` without a renderVideo method", () => {
    const adapter = createMockAdapter({ still: true, range: true, video: true });
    expect(implementedCapabilities(adapter).video).toBe(false);
    const result = checkRendererAdapterConformance(adapter);
    expect(result.ok).toBe(false);
    expect(result.mismatches.map((m) => m.capability)).toEqual(["video"]);
  });

  it("passes when an optional renderVideo method backs `video: true`", () => {
    const base = createMockAdapter({ still: true, range: true, video: true });
    const adapter: RendererAdapter = {
      ...base,
      async renderVideo(params): Promise<VideoAdapterOutput> {
        const preview_mode = params.preview_mode ?? DEFAULT_PREVIEW_MODE;
        return {
          kind: "video",
          rendererId: base.rendererId,
          rendererVersion: base.rendererVersion,
          preview_mode,
          reference_eligible: referenceEligibleFor(preview_mode),
          diagnostics: [],
          startFrame: params.startFrame,
          endFrame: params.endFrame,
          contentHash: ZERO_HASH,
          format: "mp4",
        };
      },
    };
    expect(() => assertAdapterCapabilitiesMatchImplementation(adapter)).not.toThrow();
    const resolved = resolveRendererAdapter(adapter);
    expect(() => assertRendererAdapterConformance(resolved)).not.toThrow();
    expect(resolved.capabilities.video).toBe(true);
  });
});

describe("output + reference validation helpers", () => {
  it("rejects an output missing a content-addressed ref", () => {
    expect(
      isAdapterOutput({
        kind: "still",
        rendererId: "mock",
        rendererVersion: "1.0.0",
        preview_mode: "same_pipeline_lowq",
        reference_eligible: true,
        diagnostics: [],
        frame: 0,
        format: "png",
      }),
    ).toBe(false);
  });

  it("rejects an output with an invalid preview_mode", () => {
    expect(() => validatePreviewMode("final")).toThrow(RangeError);
    expect(validatePreviewMode("same_pipeline_lowq")).toBe("same_pipeline_lowq");
  });

  it("links adapter output to the N02-01 RendererBinding entity", () => {
    const adapter: Pick<RendererAdapter, "rendererId"> = { rendererId: "canvas" };
    const binding = createRendererBindingFromAdapter(adapter, { kind: "canvas-doc", ref: ZERO_HASH });
    expect(binding.rendererId).toBe("canvas");
    expect(binding.document).toEqual({ kind: "canvas-doc", ref: ZERO_HASH });
  });
});

describe("static check: forbidden logic absent from this node's diff (§11.4)", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const files = readdirSync(here).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));

  const forbidden: ReadonlyArray<{ label: string; pattern: RegExp }> = [
    { label: "Remotion renderer import", pattern: /@remotion\// },
    { label: "Remotion renderMedia call", pattern: /\brenderMedia\s*\(/ },
    { label: "Remotion selectComposition call", pattern: /\bselectComposition\s*\(/ },
    { label: "renderer selection logic", pattern: /\b(?:selectRenderer|chooseRenderer)\s*\(/ },
    { label: "renderer selection type", pattern: /\bRendererSelector\b/ },
    { label: "FFmpeg invocation code", pattern: /child_process|fluent-ffmpeg|@ffmpeg\/|execFile|spawnSync|spawn\s*\(/i },
  ];

  it.each(files)("contains no forbidden logic: %s", (name) => {
    const source = readFileSync(join(here, name), "utf8");
    for (const { label, pattern } of forbidden) {
      expect(source, `${name} must not contain ${label}`).not.toMatch(pattern);
    }
  });
});
