// N05-01 Renderer Adapter Interface — Canvas conformance wrapper tests
// (node doc §10 Tests Required, §11 Acceptance Criterion 1).
//
// The structural compliance check builds the wrapper but never renders, so the
// frozen N04-05/N04-06 headless path is not launched and its behavior is
// untouched. Pure mapping helpers are tested against synthetic N04 results.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_PREVIEW_MODE,
  assertAdapterCapabilitiesMatchImplementation,
  assertRendererAdapterConformance,
  checkRendererAdapterConformance,
  isKindEnforcedAdapter,
  isRendererAdapter,
  type ContentHash,
} from "@motion/core/renderer-adapter";
import { describe, expect, it } from "vitest";

import { LOCKED_CHROME_VERSION } from "../chrome-version-lock/index.js";
import type { RangeRenderResult } from "../range-render.js";
import { registerCanvasScene } from "../scene-source-gate.js";
import type { StillRenderResult } from "../still-render.js";
import {
  CANVAS_FRAME_FORMAT,
  CANVAS_RENDERER_ID,
  adapterOutputMeta,
  createCanvasRendererAdapter,
  toFramesAdapterOutput,
  toStillAdapterOutput,
} from "./canvas-adapter.js";

const HASH_A = `sha256:${"a".repeat(64)}` as ContentHash;
const HASH_B = `sha256:${"b".repeat(64)}` as ContentHash;

const scene = registerCanvasScene((): void => {});

function stillResult(frame: number, hash: string): StillRenderResult {
  return {
    frame,
    imageBytes: Buffer.from([1, 2, 3]),
    format: "png",
    contentHash: hash,
    diagnostics: [],
  };
}

describe("Canvas adapter satisfies RendererAdapter without touching N04 behavior", () => {
  it("is a RendererAdapter with { still, range } and no native video", () => {
    const adapter = createCanvasRendererAdapter({ scene });
    expect(isRendererAdapter(adapter)).toBe(true);
    expect(() => assertAdapterCapabilitiesMatchImplementation(adapter)).not.toThrow();
    expect(adapter.capabilities).toEqual({ still: true, range: true, video: false });
    expect(adapter.rendererId).toBe(CANVAS_RENDERER_ID);
    expect(adapter.rendererVersion).toBe(LOCKED_CHROME_VERSION);
  });

  it("is produced by the kind-enforcing access entry and passes the conformance gate", () => {
    const adapter = createCanvasRendererAdapter({ scene });
    expect(isKindEnforcedAdapter(adapter)).toBe(true);
    expect(() => assertRendererAdapterConformance(adapter)).not.toThrow();
    expect(checkRendererAdapterConformance(adapter)).toEqual({
      ok: true,
      mismatches: [],
      outputKindEnforced: true,
    });
  });

  it("honors a rendererVersion override for the CAS key/provenance", () => {
    const adapter = createCanvasRendererAdapter({ scene, rendererVersion: "canvas-test" });
    expect(adapter.rendererVersion).toBe("canvas-test");
  });
});

describe("shape mapping keeps content-addressed refs and drops bytes", () => {
  it("maps a still result to a content-addressed still output", () => {
    const meta = adapterOutputMeta(LOCKED_CHROME_VERSION, DEFAULT_PREVIEW_MODE);
    const output = toStillAdapterOutput(stillResult(4, HASH_A), meta);
    expect(output.kind).toBe("still");
    expect(output.frame).toBe(4);
    expect(output.contentHash).toBe(HASH_A);
    expect(output.format).toBe(CANVAS_FRAME_FORMAT);
    expect(output.preview_mode).toBe("same_pipeline_lowq");
    expect(output.reference_eligible).toBe(true);
    expect(output.rendererId).toBe(CANVAS_RENDERER_ID);
    expect("imageBytes" in output).toBe(false);
  });

  it("maps a range result to a frames output preserving per-frame diagnostics", () => {
    const range: RangeRenderResult = {
      frames: [stillResult(0, HASH_A), stillResult(1, HASH_B)],
      diagnostics: [],
    };
    const meta = adapterOutputMeta(LOCKED_CHROME_VERSION, "approximate_live");
    const output = toFramesAdapterOutput(range, 0, 2, meta);
    expect(output.kind).toBe("frames");
    expect(output.startFrame).toBe(0);
    expect(output.endFrame).toBe(2);
    expect(output.frames.map((f) => f.contentHash)).toEqual([HASH_A, HASH_B]);
    expect(output.frames.map((f) => f.format)).toEqual(["png", "png"]);
    expect(output.reference_eligible).toBe(false);
  });
});

describe("static check: wrapper contains no forbidden logic (§11.4)", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const files = readdirSync(here).filter(
    (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
  );
  const forbidden: ReadonlyArray<{ label: string; pattern: RegExp }> = [
    { label: "Remotion renderer import", pattern: /@remotion\// },
    { label: "Remotion renderMedia call", pattern: /\brenderMedia\s*\(/ },
    { label: "Remotion selectComposition call", pattern: /\bselectComposition\s*\(/ },
    { label: "renderer selection logic", pattern: /\b(?:selectRenderer|chooseRenderer)\s*\(/ },
    { label: "FFmpeg invocation code", pattern: /child_process|fluent-ffmpeg|@ffmpeg\/|execFile|spawnSync|spawn\s*\(/i },
  ];

  it.each(files)("contains no forbidden logic: %s", (name) => {
    const source = readFileSync(join(here, name), "utf8");
    for (const { label, pattern } of forbidden) {
      expect(source, `${name} must not contain ${label}`).not.toMatch(pattern);
    }
  });
});
