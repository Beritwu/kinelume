// N05-07 Rendering & Export Test Harness — end-to-end suite.
//
// Source of truth:
//   - docs/construction/N05-rendering-export/N05-07-rendering-export-test-harness.md
//     §10 (Tests Required — normal path, fallback path, selection-in-provenance
//     assertion, artifact integrity, regression discoverability) and §11
//     (Acceptance Criteria).
//   - docs/construction/N05-rendering-export/README.md Completion Condition.
//   - docs/construction/PROOF_PROTOCOL.md §3 renderer-class evidence.
//
// This is the suite that IS the node's deliverable: it composes the N05-01..06
// implementations rather than re-testing any single one. Environment-specific
// seams (headless browser, Remotion engine, kinocut process) are the documented
// test seams of their owning nodes, so the suite is deterministic and runs with
// no external runtime. The real kinocut path is covered by the gated suite in
// `real-kinocut.test.ts`.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, relative, sep, dirname } from "node:path";

import type { ProjectStoreConnection } from "@motion/project-store";
import { checkRendererAdapterConformance } from "@motion/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTestDbConnection,
  disposeTestDbConnection,
} from "../fixtures/project-state/index.js";
import {
  N05_E2E_ASSET_HASH,
  N05_E2E_CONFIG,
  N05_E2E_RENDER_RANGE,
  N05_E2E_SUITE_ID,
  N05_E2E_TOOLCHAIN,
  collectN05Evidence,
  createHarnessCanvasAdapter,
  createHarnessRemotionAdapter,
  recomputeFinalArtifactHash,
  runN05EndToEnd,
  type N05EndToEndDirs,
  type N05EndToEndResult,
} from "./index.js";

const CONTENT_HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;
const EXPECTED_CHAIN = ["asset", "shot", "render_job", "composition", "final_artifact"];
const CANVAS_FAILURE_CHROME_VERSION = "999.0.0.1";

let connection: ProjectStoreConnection;
let dirs: N05EndToEndDirs;
let evidenceDir: string;
let tempDirs: string[];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  tempDirs = [];
  connection = createTestDbConnection();
  dirs = {
    renderDir: makeTempDir("n05-07-render-"),
    outputRoot: makeTempDir("n05-07-remotion-"),
    finalDir: makeTempDir("n05-07-final-"),
  };
  evidenceDir = makeTempDir("n05-07-evidence-");
});

afterEach(() => {
  disposeTestDbConnection(connection);
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function succeed(result: N05EndToEndResult): NonNullable<N05EndToEndResult["receipt"]> {
  expect(result.outcome.ok).toBe(true);
  if (!result.outcome.ok || result.receipt === null) {
    throw new Error("expected a successful end-to-end run");
  }
  return result.receipt;
}

/**
 * First-occurrence-ordered distinct node kinds of a lineage walk.
 *
 * The persisted walk can contain more than one `asset → shot` edge for the same
 * asset (N02-06 `createShot` records one from the RendererBinding document ref,
 * and N05-05 records the explicit `sourceAssets`); the walk is append-only, so
 * the distinct ordered kinds — not the raw multiplicity — are the stable
 * assertion target. Recorded in the node Construction Record.
 */
function distinctChainKinds(chain: readonly { readonly nodeKind: string }[]): string[] {
  const seen = new Set<string>();
  const kinds: string[] = [];
  for (const node of chain) {
    if (!seen.has(node.nodeKind)) {
      seen.add(node.nodeKind);
      kinds.push(node.nodeKind);
    }
  }
  return kinds;
}

describe("N05-07 end-to-end: Capability → selection → render → kinocut → provenance", () => {
  it("§11.1/§11.2 normal path: component selects Remotion and the published MP4 matches its receipt", async () => {
    const result = await runN05EndToEnd(connection, dirs, { assetForm: "component" });
    const receipt = succeed(result);

    // Capability step: the persisted invocation resolved through N03.
    expect(result.fixture.capabilityResolution.status).toBe("resolved");

    // Selection step: deterministic rule table picked Remotion.
    expect(receipt.renderer.preferredRendererId).toBe("remotion");
    expect(receipt.renderer.selectedRendererId).toBe("remotion");
    expect(receipt.renderer.fallbackOccurred).toBe(false);

    // Render step: one artifact per frame in the half-open range.
    expect(receipt.renderedArtifacts).toHaveLength(
      N05_E2E_RENDER_RANGE.endFrame - N05_E2E_RENDER_RANGE.startFrame,
    );

    // Export step: exactly one post-processing call, through the N05-04 seam.
    expect(result.transportCalls).toBe(1);

    // Product integrity: the published file's recomputed hash equals the receipt.
    expect(receipt.finalArtifact.contentHash).toMatch(CONTENT_HASH_PATTERN);
    expect(existsSync(receipt.finalArtifact.path)).toBe(true);
    expect(recomputeFinalArtifactHash(result)).toBe(receipt.finalArtifact.contentHash);
    expect(receipt.finalArtifact.sizeBytes).toBeGreaterThan(0);
  });

  it("§11.1 normal path: procedural-2d selects the host and records the full AI-12 chain", async () => {
    const result = await runN05EndToEnd(connection, dirs, { assetForm: "procedural-2d" });
    const receipt = succeed(result);

    expect(receipt.renderer.preferredRendererId).toBe("remotion");
    expect(receipt.renderer.selectedRendererId).toBe("remotion");
    expect(receipt.renderer.fallbackOccurred).toBe(false);
    expect(receipt.chain.map((node) => node.nodeKind)).toEqual(EXPECTED_CHAIN);
    expect(receipt.sourceAssets).toContain(N05_E2E_ASSET_HASH);
    expect(recomputeFinalArtifactHash(result)).toBe(receipt.finalArtifact.contentHash);
  });

  it("§11.2 the renderer selection result is queryable in provenance (N02-05 read-back)", async () => {
    const result = await runN05EndToEnd(connection, dirs, { assetForm: "component" });
    const receipt = succeed(result);

    expect(result.trace).not.toBeNull();
    const trace = result.trace;
    if (trace === null) throw new Error("expected a persisted receipt trace");

    // The receipt rebuilt purely from the provenance store agrees with the
    // in-memory receipt on the ACTUALLY selected renderer.
    expect(trace.renderer).not.toBeNull();
    expect(trace.renderer?.selectedRendererId).toBe(receipt.renderer.selectedRendererId);
    expect(trace.renderer?.toolchainVersion).toBe(N05_E2E_TOOLCHAIN);

    expect(trace.finalArtifactId).toBe(receipt.finalArtifact.contentHash);
    expect(distinctChainKinds(trace.chain)).toEqual(EXPECTED_CHAIN);
    expect(trace.sourceAssets).toContain(N05_E2E_ASSET_HASH);
    expect(trace.edges.some((edge) => edge.edgeKind === "environment")).toBe(true);
  });

  it("§11.3 with one composition host there is no fallback: the host is selected for procedural-2d too", async () => {
    const result = await runN05EndToEnd(connection, dirs, {
      assetForm: "procedural-2d",
      canvasChromeVersion: CANVAS_FAILURE_CHROME_VERSION,
    });
    const receipt = succeed(result);

    // ACR-FACTORY-C-HOST-001 (FP09): Remotion is the single host, so a Canvas
    // failure can no longer drive a fallback — Canvas is never selected.
    expect(receipt.renderer.preferredRendererId).toBe("remotion");
    expect(receipt.renderer.selectedRendererId).toBe("remotion");
    expect(receipt.renderer.fallbackOccurred).toBe(false);

    // The run still produced a usable, content-addressed final artifact.
    expect(recomputeFinalArtifactHash(result)).toBe(receipt.finalArtifact.contentHash);

    // Provenance records the selected host renderer.
    expect(result.trace?.renderer?.selectedRendererId).toBe("remotion");
    const environmentEdges =
      result.trace?.edges.filter((edge) => edge.edgeKind === "environment") ?? [];
    expect(environmentEdges).toHaveLength(1);
    expect(environmentEdges[0]?.fromNodeId).toBe("remotion");
  });

  it("§11.5 / §6.4 collects rendered-artifact + frame-evidence outside git (PROOF_PROTOCOL §3/§5)", async () => {
    const result = await runN05EndToEnd(connection, dirs, { assetForm: "component" });
    const receipt = succeed(result);
    const evidence = collectN05Evidence(result, evidenceDir);

    expect(evidence.nodeId).toBe("N05-07-rendering-export-test-harness");
    expect(evidence.finalArtifact.contentHash).toBe(receipt.finalArtifact.contentHash);
    expect(existsSync(evidence.finalArtifact.recordedPath)).toBe(true);
    expect(recomputeFinalArtifactHash(result)).toBe(evidence.finalArtifact.contentHash);

    expect(evidence.frameEvidence).not.toBeNull();
    if (evidence.frameEvidence === null) throw new Error("expected frame evidence");
    expect(evidence.frameEvidence.contentHash).toMatch(CONTENT_HASH_PATTERN);
    expect(existsSync(evidence.frameEvidence.recordedPath)).toBe(true);

    expect(evidence.provenanceChain.map((node) => node.nodeKind)).toEqual(EXPECTED_CHAIN);
    expect(evidence.provenanceRenderer?.selectedRendererId).toBe(evidence.selectedRendererId);

    // Persist the evidence record so the proof can cite its hashes.
    writeFileSync(join(evidenceDir, "evidence.json"), JSON.stringify(evidence, null, 2));

    // Optional stable collection point for the node proof: when set, the
    // artifact + frame evidence + record are also written there (outside git).
    const stableDir = process.env.N05_07_EVIDENCE_DIR;
    if (stableDir !== undefined && stableDir.length > 0) {
      mkdirSync(stableDir, { recursive: true });
      const stableEvidence = collectN05Evidence(result, stableDir);
      writeFileSync(join(stableDir, "evidence.json"), JSON.stringify(stableEvidence, null, 2));
    }
  });

  it("§10 product integrity: recomputation diverges the moment the bytes change", async () => {
    const result = await runN05EndToEnd(connection, dirs, { assetForm: "procedural-2d" });
    const receipt = succeed(result);

    expect(recomputeFinalArtifactHash(result)).toBe(receipt.finalArtifact.contentHash);

    const tampered = join(evidenceDir, "tampered.mp4");
    writeFileSync(
      tampered,
      Buffer.concat([readFileSync(receipt.finalArtifact.path), Buffer.from([0])]),
    );
    expect(
      recomputeFinalArtifactHash({
        ...result,
        receipt: { ...receipt, finalArtifact: { ...receipt.finalArtifact, path: tampered } },
      }),
    ).not.toBe(receipt.finalArtifact.contentHash);
  });

  it("§11.4 harness adapters are kind-enforced and pass the N05-03 trust gate (F-NEW-01/02)", () => {
    const canvas = createHarnessCanvasAdapter({
      outputDir: dirs.renderDir,
      config: N05_E2E_CONFIG,
    });
    const remotion = createHarnessRemotionAdapter({
      outputRoot: dirs.outputRoot,
      config: N05_E2E_CONFIG,
      compositionId: "gate-check",
      documentRef: N05_E2E_ASSET_HASH as `sha256:${string}`,
      entryPoint: join(dirs.outputRoot, "entry.tsx"),
    });
    // Both harness adapters must be produced through resolveRendererAdapter so
    // N05-03's fail-closed trust gate accepts exactly what the harness injects.
    expect(checkRendererAdapterConformance(canvas.adapter).ok).toBe(true);
    expect(checkRendererAdapterConformance(remotion.adapter).ok).toBe(true);
  });

  it("§10 regression discoverability: the suite is discovered by the N01-05 vitest gate", () => {
    // Resolve the repository root from this file, never from `process.cwd()`:
    // `pnpm --filter <pkg> test` runs Vitest with the package as cwd.
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
    const configPath = join(repoRoot, "vitest.config.ts");
    const configText = readFileSync(configPath, "utf8");
    expect(configText).toContain("packages/*/src/**/*.test.ts");

    const here = relative(repoRoot, fileURLToPath(import.meta.url))
      .split(sep)
      .join("/");
    expect(here).toBe("packages/test-support/src/n05-e2e/rendering-export.test.ts");
    expect(N05_E2E_SUITE_ID).toBe("n05-07-rendering-export-e2e");
  });
});
