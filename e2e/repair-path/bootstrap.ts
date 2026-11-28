// N10-03-e2e-repair-path-test — the assembled-process entry for the repair-path
// E2E suite.
//
// Authority:
//   - docs/construction/N10-integration-closure/N10-03-e2e-repair-path-test.md
//     §6/§7/§10/§11 (a repo-root E2E that drives the N10-01-assembled
//     `apps/mcp-server` process over real JSON-RPC and exercises the N06
//     delivery gate against a deliberately spec-violating Shot).
//   - apps/mcp-server/README.md "Composition seams": N10-01 injects every
//     environment-heavy Core seam; this entry injects the deterministic
//     `@motion/test-support/n05-e2e` seams (or the real adapters) exactly as the
//     N10-02 happy-path entry does.
//
// It imports only the frozen public surfaces (the composition root, the stdio
// entry) and adds no product behaviour. The external Chrome / Remotion /
// kinocut processes are the ONLY substituted parts (environment limitation
// recorded in the Construction Record); every N02–N09 production code path runs.
//
// Difference from N10-02's entry: this probe reports the artifact's REAL
// measured frame count (from the frame set the render step actually produced)
// instead of echoing `expectedSpec.frameCount`. That is what makes the N06-02
// D3/D6 fail-closed checks able to observe a shot whose declared duration
// disagrees with the delivered composition (node §6.1).
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { createMcpServerRuntime, serveStdioJsonRpc } from "../../apps/mcp-server/src/index.ts";
import type { RenderStep } from "../../packages/core/src/index.ts";
import { createNativeCapabilityEffectModule } from "../../packages/renderer-native/src/host/effect-module.ts";
import {
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  openProjectStore,
  type RendererDocumentAdmission,
} from "../../packages/project-store/src/index.ts";
import {
  N05_E2E_COMPOSITION,
  N05_E2E_CONFIG,
  N05_E2E_RENDER_PARAMS,
  N05_E2E_SEED,
  createHarnessCanvasAdapter,
  createHarnessExportInvoker,
  createHarnessRemotionAdapter,
} from "../../packages/test-support/src/n05-e2e/index.ts";

const TOOLCHAIN_VERSION = "e2e-n10-03-toolchain";

function log(message: string): void {
  process.stderr.write(`[n10-03-bootstrap] ${message}\n`);
}

function sha256OfFile(path: string): string {
  return `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
}

const dataDir = process.env["MOTION_MCP_DATA_DIR"];
if (dataDir === undefined || dataDir.length === 0) {
  log("fatal: MOTION_MCP_DATA_DIR is required");
  process.exit(2);
}
const projectId = process.env["MOTION_MCP_PROJECT_ID"] ?? "n10-03-e2e";

const renderDir = join(dataDir, "render");
const remotionDir = join(dataDir, "remotion");
const outputDir = join(dataDir, "artifacts");
mkdirSync(renderDir, { recursive: true });
mkdirSync(remotionDir, { recursive: true });
mkdirSync(outputDir, { recursive: true });

const documents = new Map<string, RendererDocumentAdmission>();
const fixtureBytes = (rendererId: string) => Buffer.from(`n10-03-repair-${rendererId}`);
const canvas = createHarnessCanvasAdapter({ outputDir: renderDir, config: N05_E2E_CONFIG });
const remotion = createHarnessRemotionAdapter({
  outputRoot: remotionDir,
  config: N05_E2E_CONFIG,
  compositionId: "n10-03",
  documentRef: `sha256:${createHash("sha256").update(fixtureBytes("remotion")).digest("hex")}`,
  entryPoint: join(remotionDir, "entry.tsx"),
});
const exportInvoker = createHarnessExportInvoker("n10-03");

/**
 * The measured frame count of the most recent render step.
 *
 * The N05-07 harness renders the project composition's frame domain (the
 * environment-substituted renderer). Recording `frames.length` here lets the
 * artifact probe report the REAL delivered frame count rather than the declared
 * spec, which is the seam the delivery gate is meant to compare against.
 */
let lastRenderedFrameCount = 0;

const renderStep: RenderStep = async (selection) => {
  const adapter = selection.adapter;
  if (adapter === null) {
    throw new Error("N10-03 bootstrap: selection produced no adapter to render with");
  }
  const bundle =
    adapter.rendererId === "remotion" ? remotion : adapter.rendererId === "canvas" ? canvas : null;
  if (bundle === null) {
    throw new Error(`N10-03 bootstrap: no frame sink for renderer ${adapter.rendererId}`);
  }
  const output = await adapter.renderRange(
    0,
    N05_E2E_COMPOSITION.durationInFrames,
    N05_E2E_RENDER_PARAMS,
  );
  if (output.kind !== "frames") {
    throw new Error(`N10-03 bootstrap: expected a frame sequence, got ${output.kind}`);
  }
  lastRenderedFrameCount = output.frames.length;
  const executedDocument = documents.get(adapter.rendererId);
  if (executedDocument === undefined) throw new Error("No admitted document for harness adapter");
  const artifacts = output.frames.map((entry) => {
    const path = bundle.framePath(entry.frame);
    if (path === undefined) {
      throw new Error(`N10-03 bootstrap: renderer reported frame ${entry.frame} but wrote no file`);
    }
    return { path, contentHash: entry.contentHash, format: entry.format };
  });
  return { artifacts, executedDocument };
};

function publishedArtifactPath(): string {
  const entries = readdirSync(outputDir).filter((name) => name.endsWith(".mp4"));
  const first = entries[0];
  if (first === undefined) {
    throw new Error("n10-03 probe: no published .mp4 artifact found in the output directory");
  }
  return join(outputDir, first);
}

/**
 * The read-only artifact probe (N06-02 measurement seam).
 *
 * Width/height/frame-rate/codec are the harness composition's real facts and are
 * taken from `expectedSpec`; D8 integrity and the evidence ref are anchored to
 * the REAL published bytes on disk. `frameCount`/`durationSeconds` report what
 * the render step actually produced, so a shot whose declared duration disagrees
 * with the delivered composition surfaces as a deterministic D3/D6 failure.
 */
const artifactProbe = async (request: {
  readonly expectedSpec: {
    readonly width: number;
    readonly height: number;
    readonly frameRate: { readonly numerator: number; readonly denominator: number };
    readonly video: { readonly codec: string; readonly profile?: string; readonly pixFmt?: string };
  };
}) => {
  const path = publishedArtifactPath();
  const contentHash = sha256OfFile(path);
  const spec = request.expectedSpec;
  const measuredFrameCount = lastRenderedFrameCount;
  const measuredDuration =
    measuredFrameCount * (spec.frameRate.denominator / spec.frameRate.numerator);
  return {
    renderedArtifactRef: { casRef: contentHash },
    facts: {
      width: spec.width,
      height: spec.height,
      frameRate: spec.frameRate,
      frameCount: measuredFrameCount,
      video: spec.video,
      audioTracks: [],
      durationSeconds: measuredDuration,
      videoDurationSeconds: measuredDuration,
      audioDurationSeconds: null,
      integrity: { readable: true, sizeBytes: statSync(path).size, contentHash },
      loudnessLufs: null,
      truePeakDbtp: null,
      silenceSegments: [],
      blackSegments: [],
      maskingWarnings: [],
    },
  };
};

const runtime = await createMcpServerRuntime({
  dataDir,
  dbPath: join(dataDir, "store.sqlite"),
  projectId,
  projectComposition: N05_E2E_COMPOSITION,
  projectSeed: N05_E2E_SEED,
  adapters: [canvas.adapter, remotion.adapter],
  // The harness binds Shots to the `remotion` renderer binding. Wire the real
  // native capability effect module under that binding so `camera.move` (and
  // every other mounted capability) resolves instead of failing closed with
  // CAPABILITY_EFFECT_UNSUPPORTED_BINDING. The module only materializes pure
  // data; the harness renderer remains the substituted frame sink.
  effectModules: [createNativeCapabilityEffectModule({ bindingId: "remotion" })],
  defaultRendererBindingFor: ({ rendererId }) => {
    const document = documents.get(rendererId);
    return document ? { rendererId, document: { kind: document.kind, ref: document.ref } } : null;
  },
  renderStep,
  exportInvoker: exportInvoker.invoker,
  artifactProbe,
  outputDirectory: outputDir,
  toolchainVersion: TOOLCHAIN_VERSION,
  now: () => 0,
});

// Re-admission on the second child launch reuses the same content addresses.
const connection = openProjectStore(join(dataDir, "store.sqlite"));
try {
  const registry = createRendererDocumentRegistry();
  const store = createRendererDocumentStore(connection, join(dataDir, "cas"), registry);
  for (const [rendererId, kind] of [
    ["canvas", "canvas-scene"],
    ["remotion", "remotion-composition"],
  ] as const) {
    registry.register({
      rendererId,
      kind,
      versions: ["1"],
      validate(bytes) {
        if (!Buffer.from(bytes).equals(fixtureBytes(rendererId)))
          throw new Error("Unknown repair fixture");
      },
    });
    documents.set(
      rendererId,
      store.putRendererDocument({
        projectId,
        rendererId,
        kind,
        version: "1",
        bytes: fixtureBytes(rendererId),
        trustedSource: "repair-path-harness",
      }),
    );
  }
} finally {
  connection.close();
}

const server = serveStdioJsonRpc({ dispatcher: runtime.dispatcher });

let shuttingDown = false;
const shutdown = async (reason: string): Promise<void> => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  log(`shutting down (${reason})`);
  server.stop();
  await runtime.close();
  process.exit(0);
};

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

log(`listening on stdio (project=${runtime.projectId}, tools=${runtime.status().toolCount})`);
process.stderr.write("READY\n");

await server.closed;
await shutdown("stdio-closed");
