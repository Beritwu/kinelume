// FP09-single-remotion-host — renderer-selection tests, rewritten for the single
// composition host (ACR-FACTORY-C-HOST-001).
//
// The renderer-era N05-03 behavior is preserved in shape: a structured
// requirement resolves deterministically, a Capability override wins, selection
// is fail-closed against an untrusted adapter, and the actually-selected renderer
// enters the derived cache key. What changed with FP09:
//   * Remotion is the ONLY CORE renderer; Canvas is a read-only legacy id that is
//     never selectable (a canvas override is refused).
//   * The redefined AI-09 selects a component/producer/capability pack, recorded
//     via the same provenance edge mechanism and covered in the composition tests
//     below.
//
// The per-node test file lives under `src/` because the frozen root
// `vitest.config.ts` discovers only `packages/*/src/**/*.test.ts` (N01-03).
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import { computeDerivedCacheKey, getEdgesFrom, openProjectStore, runMigrations } from "@motion/project-store";
import type { ProjectStoreConnection } from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type {
  AdapterRenderParams,
  ContentHash,
  FramesAdapterOutput,
  RendererAdapter,
  StillAdapterOutput,
} from "../renderer-adapter/index.js";
import { checkRendererAdapterConformance, resolveRendererAdapter } from "../renderer-adapter/index.js";
import {
  CORE_HOST_ID,
  CORE_RENDERER_IDS,
  LEGACY_RENDERER_IDS,
  computeCompositionCacheKey,
  createStillRenderProbe,
  isCoreRendererId,
  isLegacyRendererId,
  recordCompositionSelectionProvenance,
  recordRendererSelectionProvenance,
  resolveCompositionPlan,
  resolveRendererPlan,
  selectCompositionTarget,
  selectRenderer,
  toRendererSelectionEdgeInput,
  type CompositionDerivedInputs,
  type RendererDerivedInputs,
  type RendererRequirement,
} from "./index.js";

const REMOTION_VERSION = "4.0.533";
const FRAME = 7;
const SEED = 42;

const CONFIG: FrameClockConfig = { fps: 30, durationInFrames: 90, width: 64, height: 64 };
const RENDER_PARAMS: AdapterRenderParams = { config: CONFIG, seed: SEED };

const ERROR_ENVELOPE: DiagnosticEnvelope = {
  phase: "capture",
  severity: "error",
  code: "FRAME_CAPTURE_FAILED",
  message: "synthetic capture failure",
};

const HASH_A = `sha256:${"a".repeat(64)}`;
const HASH_B = `sha256:${"b".repeat(64)}`;
const HASH_ZERO: ContentHash = `sha256:${"0".repeat(64)}`;

type Behavior = "success" | "error" | "throw";

function stillOutput(rendererId: string, rendererVersion: string): StillAdapterOutput {
  return {
    kind: "still",
    rendererId,
    rendererVersion,
    preview_mode: "same_pipeline_lowq",
    reference_eligible: true,
    diagnostics: [],
    frame: FRAME,
    contentHash: HASH_ZERO,
    format: "png",
  };
}

function framesOutput(rendererId: string, rendererVersion: string): FramesAdapterOutput {
  return {
    kind: "frames",
    rendererId,
    rendererVersion,
    preview_mode: "same_pipeline_lowq",
    reference_eligible: true,
    diagnostics: [],
    startFrame: 0,
    endFrame: 1,
    frames: [{ frame: 0, contentHash: HASH_ZERO, format: "png", diagnostics: [] }],
  };
}

function makeAdapterObject(rendererId: string, rendererVersion: string, behavior: Behavior): RendererAdapter {
  return {
    rendererId,
    rendererVersion,
    capabilities: { still: true, range: true, video: false },
    async renderStill(): Promise<StillAdapterOutput> {
      if (behavior === "throw") {
        throw new Error(`${rendererId} exploded`);
      }
      const output = stillOutput(rendererId, rendererVersion);
      return behavior === "error" ? { ...output, diagnostics: [ERROR_ENVELOPE] } : output;
    },
    async renderRange(): Promise<FramesAdapterOutput> {
      return framesOutput(rendererId, rendererVersion);
    },
  };
}

function makeAdapter(rendererId: string, rendererVersion: string, behavior: Behavior): RendererAdapter {
  return resolveRendererAdapter(makeAdapterObject(rendererId, rendererVersion, behavior));
}

const remotionSuccess = makeAdapter("remotion", REMOTION_VERSION, "success");
const remotionError = makeAdapter("remotion", REMOTION_VERSION, "error");
// An injected Canvas adapter is structurally valid but can never be selected
// (Canvas is a read-only legacy id, not a CORE renderer).
const canvasSuccess = makeAdapter("canvas", "chrome-1.2.3", "success");

const DERIVED_INPUTS: RendererDerivedInputs = {
  renderedInputs: {
    assetHashes: [HASH_A],
    rendererDocumentHash: HASH_B,
    projectRevisionHash: "rev-1",
    capabilityParamsHashes: [],
  },
  toolchainVersion: "node-22/chrome-1.2.3",
  params: { fps: CONFIG.fps, width: CONFIG.width, height: CONFIG.height },
  seed: SEED,
};

const COMPOSITION_DERIVED: CompositionDerivedInputs = {
  renderedInputs: DERIVED_INPUTS.renderedInputs,
  toolchainVersion: DERIVED_INPUTS.toolchainVersion,
  params: DERIVED_INPUTS.params,
  seed: DERIVED_INPUTS.seed,
};

const COMPONENT: RendererRequirement = { assetForm: "component" };
const PROCEDURAL: RendererRequirement = { assetForm: "procedural-2d" };

describe("FP09 — host renderer selection (single composition host)", () => {
  it("§11.1: a structured requirement maps deterministically to the single host", () => {
    const a = resolveRendererPlan({ assetForm: "procedural-2d" });
    const b = resolveRendererPlan({ assetForm: "procedural-2d" });
    expect(a.matched).toBe(true);
    expect(a.preferredRendererId).toBe("remotion");
    expect(a).toEqual(b);

    expect(resolveRendererPlan({ assetForm: "vector" }).preferredRendererId).toBe("remotion");
    expect(resolveRendererPlan({ assetForm: "component" }).preferredRendererId).toBe("remotion");
    expect(
      resolveRendererPlan({ assetForm: "vector", requiresReactComponent: true }).preferredRendererId,
    ).toBe("remotion");
  });

  it("§6.1: isPreview is carried but does not change routing", () => {
    const final = resolveRendererPlan({ assetForm: "component", isPreview: false });
    const preview = resolveRendererPlan({ assetForm: "component", isPreview: true });
    expect(preview).toEqual(final);
  });

  it("§11.2: a Capability override naming the host wins over the rule table", () => {
    const plan = resolveRendererPlan(COMPONENT, { renderer: "remotion", source: "recipe:demo" });
    expect(plan.matched).toBe(true);
    expect(plan.preferredRendererId).toBe("remotion");
    expect(plan.overrideApplied).toBe(true);
  });

  it("§6 item 3: a canvas override is refused — Canvas is never selectable", () => {
    const plan = resolveRendererPlan(COMPONENT, { renderer: "canvas" });
    expect(plan.matched).toBe(false);
    expect(plan.preferredRendererId).toBeNull();
    expect(plan.diagnostics.map((d) => d.code)).toContain("RENDERER_SELECTION_INVALID_OVERRIDE");
  });

  it("§10.5: an uncovered requirement returns an explicit no-match, never a silent default", () => {
    const plan = resolveRendererPlan({ assetForm: "3d" });
    expect(plan.matched).toBe(false);
    expect(plan.preferredRendererId).toBeNull();
    expect(plan.fallbackChain).toEqual([]);
    expect(plan.diagnostics.map((d) => d.code)).toContain("RENDERER_SELECTION_NO_MATCH");
  });

  it("§8/§6.6: an out-of-scope override is refused with an explicit diagnostic", () => {
    const plan = resolveRendererPlan(COMPONENT, { renderer: "hyperframes" });
    expect(plan.matched).toBe(false);
    expect(plan.diagnostics.map((d) => d.code)).toContain("RENDERER_SELECTION_INVALID_OVERRIDE");
  });

  it("§11.5 / §6 item 1: the candidate domain is exactly the single host; canvas is a legacy id", () => {
    expect([...CORE_RENDERER_IDS]).toEqual(["remotion"]);
    expect([...LEGACY_RENDERER_IDS]).toEqual(["canvas"]);
    expect(isCoreRendererId("canvas")).toBe(false);
    expect(isCoreRendererId("remotion")).toBe(true);
    expect(isLegacyRendererId("canvas")).toBe(true);
    const outputs = new Set<string>();
    for (const assetForm of ["vector", "procedural-2d", "component", "3d"] as const) {
      const plan = resolveRendererPlan({ assetForm });
      if (plan.preferredRendererId !== null) {
        outputs.add(plan.preferredRendererId);
      }
      for (const candidate of plan.fallbackChain) {
        expect(isCoreRendererId(candidate)).toBe(true);
      }
    }
    expect([...outputs]).toEqual(["remotion"]);
  });
});

describe("FP09 §6 item 2 — redefined AI-09 composition-target selection", () => {
  it("selects the React component for the component form", () => {
    const selection = selectCompositionTarget({ assetForm: "component" });
    expect(selection.matched).toBe(true);
    expect(selection.target).toEqual({ kind: "component", id: "react-component", version: "1" });
    expect(selection.hostId).toBe(CORE_HOST_ID);
  });

  it("selects the Canvas component for the vector / procedural-2d forms", () => {
    expect(selectCompositionTarget({ assetForm: "vector" }).target).toEqual({
      kind: "component",
      id: "canvas-component",
      version: "1",
    });
    expect(selectCompositionTarget({ assetForm: "procedural-2d" }).target?.id).toBe("canvas-component");
  });

  it("selects a producer or a capability pack from an explicit hint, and an override wins", () => {
    expect(selectCompositionTarget({ assetForm: "component", producer: "external-producer" }).target).toEqual({
      kind: "producer",
      id: "external-producer",
      version: "1",
    });
    expect(selectCompositionTarget({ assetForm: "component", capabilityPack: "pack-v1" }).target).toEqual({
      kind: "capability-pack",
      id: "pack-v1",
      version: "1",
    });
    const overridden = selectCompositionTarget(
      { assetForm: "component" },
      { override: { target: { kind: "capability-pack", id: "pack-v2", version: "3" } } },
    );
    expect(overridden.target).toEqual({ kind: "capability-pack", id: "pack-v2", version: "3" });
    expect(overridden.selectionProvenance?.capabilityOverrideApplied).toBe(true);
  });

  it("is deterministic and returns an explicit no-match, never a silent default", () => {
    const a = selectCompositionTarget({ assetForm: "component" });
    const b = selectCompositionTarget({ assetForm: "component" });
    expect(a).toEqual(b);

    const none = selectCompositionTarget({ assetForm: "3d" });
    expect(none.matched).toBe(false);
    expect(none.target).toBeNull();
    expect(none.diagnostics.map((d) => d.code)).toContain("COMPOSITION_SELECTION_NO_MATCH");

    const bad = selectCompositionTarget(
      { assetForm: "component" },
      { override: { target: { kind: "component", id: "", version: "1" } } },
    );
    expect(bad.matched).toBe(false);
    expect(bad.diagnostics.map((d) => d.code)).toContain("COMPOSITION_SELECTION_INVALID_OVERRIDE");
  });

  it("AI-11: the key shape is unchanged, with the host version and target version as its identity", () => {
    const targetA = resolveCompositionPlan({ assetForm: "component" }).target;
    expect(targetA).not.toBeNull();
    const target = targetA ?? { kind: "component" as const, id: "react-component", version: "1" };

    const key = computeCompositionCacheKey({
      hostId: CORE_HOST_ID,
      hostVersion: REMOTION_VERSION,
      target,
      derivedInputs: COMPOSITION_DERIVED,
    });
    // Same host + target ⇒ same key; a different host version or target version re-keys.
    expect(
      computeCompositionCacheKey({
        hostId: CORE_HOST_ID,
        hostVersion: REMOTION_VERSION,
        target,
        derivedInputs: COMPOSITION_DERIVED,
      }),
    ).toBe(key);
    const otherHost = computeCompositionCacheKey({
      hostId: CORE_HOST_ID,
      hostVersion: "4.0.999",
      target,
      derivedInputs: COMPOSITION_DERIVED,
    });
    const otherTarget = computeCompositionCacheKey({
      hostId: CORE_HOST_ID,
      hostVersion: REMOTION_VERSION,
      target: { ...target, version: "2" },
      derivedInputs: COMPOSITION_DERIVED,
    });
    expect(otherHost).not.toBe(key);
    expect(otherTarget).not.toBe(key);

    // The selected target's key matches the selection result.
    const selection = selectCompositionTarget(
      { assetForm: "component" },
      { hostVersion: REMOTION_VERSION, derivedInputs: COMPOSITION_DERIVED },
    );
    expect(selection.derivedCacheKey).toBe(key);
  });
});

describe("FP09 — selectRenderer (single host)", () => {
  it("returns the host adapter for a matched requirement", async () => {
    const first = await selectRenderer(PROCEDURAL, { adapters: [canvasSuccess, remotionSuccess] });
    const second = await selectRenderer(PROCEDURAL, { adapters: [canvasSuccess, remotionSuccess] });
    expect(first.matched).toBe(true);
    expect(first.rendererId).toBe("remotion");
    expect(first.adapter).toBe(remotionSuccess);
    expect(first).toEqual(second);
  });

  it("never selects an injected canvas adapter", async () => {
    const selection = await selectRenderer(PROCEDURAL, { adapters: [canvasSuccess] });
    expect(selection.matched).toBe(false);
    expect(selection.adapter).toBeNull();
    expect(selection.diagnostics.map((d) => d.code)).toContain(
      "RENDERER_SELECTION_ADAPTER_UNAVAILABLE",
    );
  });

  it("a no-match requirement never returns an adapter", async () => {
    const selection = await selectRenderer({ assetForm: "3d" }, { adapters: [remotionSuccess] });
    expect(selection.matched).toBe(false);
    expect(selection.rendererId).toBeNull();
    expect(selection.adapter).toBeNull();
    expect(selection.selectionProvenance).toBeNull();
  });

  it("reports ALL_CANDIDATES_FAILED when the single host candidate fails", async () => {
    const selection = await selectRenderer(PROCEDURAL, {
      adapters: [remotionError],
      probe: createStillRenderProbe(FRAME, RENDER_PARAMS),
    });
    expect(selection.matched).toBe(false);
    expect(selection.rendererId).toBeNull();
    expect(selection.diagnostics.map((d) => d.code)).toContain(
      "RENDERER_SELECTION_ALL_CANDIDATES_FAILED",
    );
  });

  it("selects the host with no fallback when its probe succeeds", async () => {
    const selection = await selectRenderer(COMPONENT, {
      adapters: [canvasSuccess, remotionSuccess],
      probe: createStillRenderProbe(FRAME, RENDER_PARAMS),
    });
    expect(selection.rendererId).toBe("remotion");
    expect(selection.fallbackOccurred).toBe(false);
    expect(selection.selectionProvenance?.fallbackReason).toBeNull();
  });
});

describe("FP09 / R3 — fail-closed adapter trust gate (F-NEW-02)", () => {
  it("premise: an unwrapped adapter is structurally valid but not conformance-trusted", () => {
    const raw = makeAdapterObject("remotion", REMOTION_VERSION, "success");
    expect(checkRendererAdapterConformance(raw).ok).toBe(false);
    expect(checkRendererAdapterConformance(resolveRendererAdapter(raw)).ok).toBe(true);
  });

  it("pure-selection path refuses an unwrapped preferred adapter (fail-closed)", async () => {
    const raw = makeAdapterObject("remotion", REMOTION_VERSION, "success");
    const selection = await selectRenderer(PROCEDURAL, { adapters: [raw] });
    expect(selection.matched).toBe(false);
    expect(selection.adapter).toBeNull();
    const gate = selection.diagnostics.find(
      (d) => d.code === "RENDERER_SELECTION_ADAPTER_UNAVAILABLE",
    );
    expect(gate?.severity).toBe("error");
    expect(gate?.message).toContain("trust gate");
    expect(gate?.message).toContain("resolveRendererAdapter");
  });

  it("probe path fails closed when the only candidate is unwrapped", async () => {
    const selection = await selectRenderer(PROCEDURAL, {
      adapters: [makeAdapterObject("remotion", REMOTION_VERSION, "success")],
      probe: createStillRenderProbe(FRAME, RENDER_PARAMS),
    });
    expect(selection.matched).toBe(false);
    expect(selection.adapter).toBeNull();
    const codes = selection.diagnostics.map((d) => d.code);
    expect(codes).toContain("RENDERER_SELECTION_ADAPTER_UNAVAILABLE");
    expect(codes).toContain("RENDERER_SELECTION_ALL_CANDIDATES_FAILED");
  });
});

describe("FP09 §10.4/§11.4 — derived cache key reflects the selected host", () => {
  it("matches the selected host on a plain selection", async () => {
    const selection = await selectRenderer(COMPONENT, {
      adapters: [remotionSuccess],
      derivedInputs: DERIVED_INPUTS,
    });
    const expected = computeDerivedCacheKey({
      renderedInputs: DERIVED_INPUTS.renderedInputs,
      rendererId: "remotion",
      rendererVersion: REMOTION_VERSION,
      toolchainVersion: DERIVED_INPUTS.toolchainVersion,
      params: DERIVED_INPUTS.params,
      seed: DERIVED_INPUTS.seed,
    });
    expect(selection.derivedCacheKey).toBe(expected);
  });

  it("is identical across two calls with the same requirement", async () => {
    const run = () => selectRenderer(COMPONENT, { adapters: [remotionSuccess], derivedInputs: DERIVED_INPUTS });
    const first = await run();
    const second = await run();
    expect(first.derivedCacheKey).not.toBeNull();
    expect(first.derivedCacheKey).toBe(second.derivedCacheKey);
  });
});

describe("FP09 §10.4 — provenance edge integration (N02-05)", () => {
  let tempDir: string;
  const PROJECT_ID = "proj-1";
  const REVISION_ID = "rev-1";
  const RECORDED_AT = "2026-01-01T00:00:00.000Z";

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "motion-fp09-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  function openSeededStore(): ProjectStoreConnection {
    const connection = openProjectStore(join(tempDir, "store.sqlite"));
    runMigrations(connection);
    connection.db
      .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
      .run(PROJECT_ID, "0.1", "{}", SEED);
    connection.db
      .prepare(
        "INSERT INTO project_revisions " +
          "(revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
          "VALUES (?, ?, NULL, ?, ?)",
      )
      .run(REVISION_ID, PROJECT_ID, "{}", RECORDED_AT);
    return connection;
  }

  it("records the selected host as an environment edge", async () => {
    const connection = openSeededStore();
    try {
      const selection = await selectRenderer(COMPONENT, {
        adapters: [remotionSuccess],
        derivedInputs: DERIVED_INPUTS,
      });
      const edge = recordRendererSelectionProvenance(connection, selection, {
        revisionId: REVISION_ID,
        renderJobId: "job-1",
        toolchainVersion: DERIVED_INPUTS.toolchainVersion,
        recordedAt: RECORDED_AT,
      });
      expect(edge.edgeKind).toBe("environment");
      expect(edge.fromNodeId).toBe("remotion");
      expect(edge.toNodeId).toBe("job-1");
      expect(getEdgesFrom(connection, "renderer_toolchain", "remotion")).toHaveLength(1);
    } finally {
      connection.close();
    }
  });

  it("records the redefined composition target as an environment edge", () => {
    const connection = openSeededStore();
    try {
      const selection = selectCompositionTarget({ assetForm: "component" });
      const edge = recordCompositionSelectionProvenance(connection, selection, {
        revisionId: REVISION_ID,
        renderJobId: "job-2",
        toolchainVersion: DERIVED_INPUTS.toolchainVersion,
        recordedAt: RECORDED_AT,
      });
      expect(edge.edgeKind).toBe("environment");
      expect(edge.fromNodeKind).toBe("renderer_toolchain");
      expect(edge.fromNodeId).toBe("component:react-component");
      expect(edge.rendererVersion).toBe("1");
      expect(edge.toNodeId).toBe("job-2");
    } finally {
      connection.close();
    }
  });

  it("refuses to build an edge input for a no-match selection", async () => {
    const selection = await selectRenderer({ assetForm: "3d" }, { adapters: [remotionSuccess] });
    expect(() =>
      toRendererSelectionEdgeInput(selection, {
        revisionId: REVISION_ID,
        renderJobId: "job-1",
        toolchainVersion: "tc",
      }),
    ).toThrow(/no-match/);
  });
});

describe("FP09 §8 — scope guard on the selection sources", () => {
  const here = dirname(fileURLToPath(import.meta.url));

  it("contains no not-yet-built renderer id or forbidden execution channel", () => {
    const sources = readdirSync(here).filter(
      (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
    );
    expect(sources.length).toBeGreaterThan(0);
    const forbidden = [
      '"hyperframes"',
      '"svg"',
      '"three"',
      '"blender"',
      '"manim"',
      '"ffmpeg"',
      "@remotion/",
      "fluent-ffmpeg",
      "child_process",
      "execFile",
      "spawnSync",
      "Math.random(",
      "new Function(",
      "eval(",
    ];
    for (const name of sources) {
      const text = readFileSync(join(here, name), "utf8");
      for (const token of forbidden) {
        expect(text, `${name} must not contain ${token}`).not.toContain(token);
      }
    }
  });
});
