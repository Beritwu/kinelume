// N05-07 Rendering & Export Test Harness 鈥?the end-to-end driver.
//
// Source of truth:
//   - docs/construction/N05-rendering-export/N05-07-rendering-export-test-harness.md
//     搂6.2/搂6.3/搂6.4/搂6.5 and 搂11 (Acceptance Criteria).
//   - docs/construction/N05-rendering-export/README.md Completion Condition:
//     銆孋apability 璋冪敤 鈫?纭畾鎬ч€夋嫨 Renderer锛圧emotion 鎴?Canvas锛夆啋 娓叉煋 鈫?缁?
//     kinocut 瀵煎嚭 MP4 鈫?provenance receipt 璁板綍銆? with the selection result
//     queryable in provenance.
//
// `runN05EndToEnd` composes the N05-01..06 implementations in exactly one
// direction: Capability (resolved + persisted via N03/N02-06) 鈫?N05-03
// deterministic selection 鈫?N05-01/N05-02 adapter render 鈫?N05-04 kinocut export
// (real client) 鈫?N05-05 atomic publish + provenance 鈫?N02-05 receipt read-back.
// It implements no product logic of its own; it is test infrastructure.
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  createStillRenderProbe,
  performAtomicExport,
  readExportReceipt,
  sha256OfFile,
  type AtomicExportOptions,
  type ExportInvoker,
  type ExportOutcome,
  type ExportReceipt,
  type ExportReceiptTrace,
} from "@motion/core";
import type { ProjectStoreConnection } from "@motion/project-store";

import type { N05ExtractedFrameEvidence } from "./frame-evidence.js";
import {
  createHarnessCanvasAdapter,
  createHarnessRemotionAdapter,
  createHarnessRenderStep,
} from "./adapters.js";
import {
  N05_E2E_ASSET_HASH,
  N05_E2E_CONFIG,
  N05_E2E_RECORDED_AT,
  N05_E2E_RENDER_PARAMS,
  N05_E2E_TOOLCHAIN,
  requirementForAssetForm,
  type N05E2EAssetForm,
} from "./config.js";
import { createHarnessExportInvoker } from "./export-invoker.js";
import { seedN05Fixture, type N05E2EFixture } from "./fixture.js";

/** Stable id used by the regression-discoverability assertion (搂10). */
export const N05_E2E_SUITE_ID = "n05-07-rendering-export-e2e";

/** The temp directories one end-to-end run needs. */
export interface N05EndToEndDirs {
  /** Canvas adapter frame output directory. */
  readonly renderDir: string;
  /** Remotion adapter output root (bundle + frame sequence). */
  readonly outputRoot: string;
  /** Where N05-05 atomically publishes the final artifact. */
  readonly finalDir: string;
}

/** One end-to-end scenario. */
export interface N05EndToEndScenario {
  readonly assetForm: N05E2EAssetForm;
  /**
   * Overrides the Chrome version the fake Canvas browser reports. A value other
   * than the N04-07 locked build makes the Canvas adapter fail its version-lock
   * check, which deterministically drives the N05-03 fallback path.
   */
  readonly canvasChromeVersion?: string;
  /**
   * Overrides the post-processing seam. Used only by the gated real-kinocut
   * suite to inject the real stdio transport; the default in-memory run leaves
   * it unset.
   */
  readonly exportInvoker?: ExportInvoker;
}

/** The full observable result of one end-to-end run. */
export interface N05EndToEndResult {
  readonly fixture: N05E2EFixture;
  readonly outcome: ExportOutcome;
  /** The in-memory receipt on success; `null` on failure. */
  readonly receipt: ExportReceipt | null;
  /** The receipt rebuilt FROM the N02-05 provenance store; `null` on failure. */
  readonly trace: ExportReceiptTrace | null;
  readonly transportCalls: number;
}

/**
 * Run the complete N05 end-to-end chain once for one scenario.
 *
 * All heavy/environment-specific seams (browser launch, Remotion engine,
 * kinocut process) are injected, so the run is deterministic and needs no
 * Chrome download, Remotion browser or kinocut installation.
 */
export async function runN05EndToEnd(
  connection: ProjectStoreConnection,
  dirs: N05EndToEndDirs,
  scenario: N05EndToEndScenario,
): Promise<N05EndToEndResult> {
  const fixture = await seedN05Fixture(connection, { assetForm: scenario.assetForm });

  const canvas = createHarnessCanvasAdapter({
    outputDir: dirs.renderDir,
    config: N05_E2E_CONFIG,
    ...(scenario.canvasChromeVersion !== undefined
      ? { chromeVersion: scenario.canvasChromeVersion }
      : {}),
  });
  const remotion = createHarnessRemotionAdapter({
    outputRoot: dirs.outputRoot,
    config: N05_E2E_CONFIG,
    compositionId: fixture.shotId,
    documentRef: N05_E2E_ASSET_HASH as `sha256:${string}`,
    entryPoint: join(dirs.outputRoot, "entry.tsx"),
  });
  const exportInvoker = createHarnessExportInvoker(scenario.assetForm);
  const renderStep = createHarnessRenderStep({ canvas, remotion });
  const probe = createStillRenderProbe(N05_E2E_RENDER_RANGE_START, N05_E2E_RENDER_PARAMS);

  const options: AtomicExportOptions = {
    requirement: requirementForAssetForm(scenario.assetForm),
    adapters: [canvas.adapter, remotion.adapter],
    exportInvoker: scenario.exportInvoker ?? exportInvoker.invoker,
    toolchainVersion: N05_E2E_TOOLCHAIN,
    outputSpec: {
      outputPath: join(dirs.finalDir, "delivery.mp4"),
      format: "mp4",
      quality: "high",
    },
    finalArtifactDirectory: dirs.finalDir,
    renderStep,
    probe,
    recordedAt: N05_E2E_RECORDED_AT,
  };

  const outcome = await performAtomicExport(connection, fixture.projectId, fixture.shotId, options);

  if (!outcome.ok) {
    return {
      fixture,
      outcome,
      receipt: null,
      trace: null,
      transportCalls:
        exportInvoker.transport.calls.length + exportInvoker.transport.imageSequenceCalls.length,
    };
  }

  const receipt = outcome.receipt;
  const trace = readExportReceipt(connection, receipt.finalArtifact.contentHash);
  return {
    fixture,
    outcome,
    receipt,
    trace,
    transportCalls:
      exportInvoker.transport.calls.length + exportInvoker.transport.imageSequenceCalls.length,
  };
}

const N05_E2E_RENDER_RANGE_START = 0;

/** A hash-referenced evidence record for the N05-07 proof (`PROOF_PROTOCOL.md` 搂3/搂5). */
export interface N05EvidenceRecord {
  readonly nodeId: "N05-07-rendering-export-test-harness";
  readonly projectId: string;
  readonly shotId: string;
  readonly preferredRendererId: string;
  readonly selectedRendererId: string;
  readonly fallbackOccurred: boolean;
  readonly capabilityResolutionStatus: string;
  readonly renderedArtifacts: readonly string[];
  readonly finalArtifact: {
    readonly path: string;
    readonly contentHash: string;
    readonly sizeBytes: number;
    readonly mimeType: string;
    readonly recordedPath: string;
  };
  readonly frameEvidence: {
    readonly contentHash: string;
    readonly recordedPath: string;
    /** Where the evidence came from; absent on the in-memory thumbnail path. */
    readonly source?: "receipt-thumbnail" | "kinocut-extract-frame";
    /** Present when `source` is `kinocut-extract-frame`: artifact, parameters, frame hash. */
    readonly extract?: {
      readonly artifactContentHash: string;
      readonly fps: number;
      readonly frameIndex: number;
      readonly timeSeconds: number;
      readonly frameSha256: string;
    };
  } | null;
  readonly provenanceChain: readonly { readonly nodeKind: string; readonly nodeId: string }[];
  readonly provenanceRenderer: {
    readonly selectedRendererId: string;
    readonly selectedRendererVersion: string;
    readonly toolchainVersion: string;
  } | null;
}

/**
 * Persist the final artifact + frame evidence outside git and return a
 * hash-referenced record.
 *
 * Large binaries never enter the repository (`PROOF_PROTOCOL.md` 搂5): only the
 * `sha256:` hashes and the external temp paths are recorded here.
 */
export function collectN05Evidence(
  result: N05EndToEndResult,
  evidenceDir: string,
  extracted?: N05ExtractedFrameEvidence,
): N05EvidenceRecord {
  if (result.receipt === null || !result.outcome.ok) {
    throw new Error("collectN05Evidence requires a successful end-to-end run");
  }
  const receipt = result.receipt;
  mkdirSync(evidenceDir, { recursive: true });

  const artifactPath = receipt.finalArtifact.path;
  if (!existsSync(artifactPath)) {
    throw new Error(`final artifact is missing on disk: ${artifactPath}`);
  }
  const recordedArtifact = join(evidenceDir, "export.mp4");
  copyFileSync(artifactPath, recordedArtifact);

  let frameEvidence: N05EvidenceRecord["frameEvidence"] = null;
  if (receipt.frameEvidence !== null) {
    const recordedFrame = join(evidenceDir, "first-frame.jpg");
    writeFileSync(recordedFrame, Buffer.from(receipt.frameEvidence.data, "base64"));
    frameEvidence = {
      contentHash: receipt.frameEvidence.contentHash,
      recordedPath: recordedFrame,
    };
  } else if (extracted !== undefined) {
    // The export carried no thumbnail (pinned kinocut `create-from-images`): use the
    // real `extract-frame` result, but only if it was taken from this very artifact.
    if (extracted.artifactContentHash !== receipt.finalArtifact.contentHash) {
      throw new Error("extracted frame evidence does not belong to the exported artifact");
    }
    const recordedFrame = join(evidenceDir, "extracted-frame.png");
    copyFileSync(extracted.framePath, recordedFrame);
    frameEvidence = {
      contentHash: extracted.frameSha256,
      recordedPath: recordedFrame,
      source: "kinocut-extract-frame",
      extract: {
        artifactContentHash: extracted.artifactContentHash,
        fps: extracted.fps,
        frameIndex: extracted.frameIndex,
        timeSeconds: extracted.timeSeconds,
        frameSha256: extracted.frameSha256,
      },
    };
  }

  return {
    nodeId: "N05-07-rendering-export-test-harness",
    projectId: receipt.projectId,
    shotId: receipt.shotId,
    preferredRendererId: receipt.renderer.preferredRendererId,
    selectedRendererId: receipt.renderer.selectedRendererId,
    fallbackOccurred: receipt.renderer.fallbackOccurred,
    capabilityResolutionStatus: result.fixture.capabilityResolution.status,
    renderedArtifacts: [...receipt.renderedArtifacts],
    finalArtifact: {
      path: artifactPath,
      contentHash: receipt.finalArtifact.contentHash,
      sizeBytes: receipt.finalArtifact.sizeBytes,
      mimeType: receipt.finalArtifact.mimeType,
      recordedPath: recordedArtifact,
    },
    frameEvidence,
    provenanceChain: receipt.chain.map((node) => ({
      nodeKind: node.nodeKind,
      nodeId: node.nodeId,
    })),
    provenanceRenderer: result.trace?.renderer ?? null,
  };
}

/**
 * Recompute the content address of the published artifact directly from disk.
 *
 * Used by the product-integrity assertion: the receipt must describe the exact
 * bytes that were published, not a stale or fabricated reference.
 */
export function recomputeFinalArtifactHash(result: N05EndToEndResult): `sha256:${string}` {
  if (result.receipt === null) {
    throw new Error("recomputeFinalArtifactHash requires a successful end-to-end run");
  }
  return sha256OfFile(result.receipt.finalArtifact.path);
}

