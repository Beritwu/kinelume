// N10-04-e2e-security-invariant-regression — assembled-process harness.
//
// Authority: docs/construction/N10-integration-closure/
//   N10-04-e2e-security-invariant-regression.md §6/§7/§9. The suite is driven
//   against the real `apps/mcp-server` composition root and its single
//   JSON-RPC stdio entry (N10-01), exactly as N10-01's own process test does. The
//   heavy, environment-specific external processes (Chrome / Remotion / kinocut)
//   are substituted by the N05-07 deterministic seams so the regression is
//   environment-independent, while every N02–N09 production code path (including
//   the N09-01..09 security guards) stays exercised.
//
// This module imports only the package *public entry* surfaces:
//   - `apps/mcp-server/src/index.ts` (composition root + server),
//   - `packages/test-support/src/n05-e2e` (the approved N05-07 test harness),
//   - `packages/core/src/index.ts` (types only).
// It never imports an `apps/mcp-server/src/security/**` module: every assertion
// is external observable behavior.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ArtifactProbePort } from "../../../packages/core/src/index.js";
import {
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  openProjectStore,
} from "../../../packages/project-store/src/index.js";
import {
  N05_E2E_ASSET_HASH,
  N05_E2E_COMPOSITION,
  N05_E2E_CONFIG,
  N05_E2E_SEED,
  createHarnessCanvasAdapter,
  createHarnessExportInvoker,
  createHarnessRemotionAdapter,
  createHarnessRenderStep,
  type HarnessExportInvoker,
} from "../../../packages/test-support/src/n05-e2e/index.js";
import {
  createMcpServerRuntime,
  serveStdioJsonRpc,
  type McpServerRuntime,
  type StdioServer,
} from "../../../apps/mcp-server/src/index.js";
import { createRpcClient, type RpcClient } from "./rpc-client.js";

/**
 * The fail-closed artifact probe when the test does not exercise `validate`.
 * `validate` requires an injected `ArtifactProbePort` (N10-01 known limitation);
 * the security regression asserts the probe stays fail-closed when unconfigured.
 */
export const failClosedArtifactProbe: ArtifactProbePort = async () => {
  throw new Error("artifact probe is not expected in the N10-04 security regression harness");
};

/** A started assembled process under test. */
export interface SecurityHarness {
  readonly dataDir: string;
  readonly client: RpcClient;
  readonly runtime: McpServerRuntime;
  readonly server: StdioServer;
  /** The one injected FFmpeg call-point seam plus its observable invocation log. */
  readonly exportSeam: HarnessExportInvoker;
  close(): Promise<void>;
}

/** Options for {@link startSecurityHarness}. */
export interface StartSecurityHarnessOptions {
  /** Explicit environment snapshot; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Explicit workspace project id; defaults to the runtime constant. */
  readonly projectId?: string;
}

/**
 * Start the assembled runtime with the N05-07 deterministic seams and bind it to
 * an in-memory stdio JSON-RPC pair. This is the same process-level assembly N10-01
 * validates; here it is the object of the I-1..I-14 security regression.
 */
export async function startSecurityHarness(
  options: StartSecurityHarnessOptions = {},
): Promise<SecurityHarness> {
  const dataDir = mkdtempSync(join(tmpdir(), "motion-n10-04-"));
  const canvas = createHarnessCanvasAdapter({
    outputDir: join(dataDir, "render"),
    config: N05_E2E_CONFIG,
  });
  const remotion = createHarnessRemotionAdapter({
    outputRoot: join(dataDir, "remotion"),
    config: N05_E2E_CONFIG,
    compositionId: "n10-04",
    documentRef: N05_E2E_ASSET_HASH as `sha256:${string}`,
    entryPoint: join(dataDir, "remotion", "entry.tsx"),
  });
  const exportSeam = createHarnessExportInvoker("n10-04");
  const documents = new Map<string, { kind: string; ref: string }>();

  const runtime = await createMcpServerRuntime({
    dataDir,
    dbPath: join(dataDir, "store.sqlite"),
    projectComposition: N05_E2E_COMPOSITION,
    projectSeed: N05_E2E_SEED,
    adapters: [canvas.adapter, remotion.adapter],
    renderStep: createHarnessRenderStep({ canvas, remotion }),
    exportInvoker: exportSeam.invoker,
    defaultRendererBindingFor: ({ rendererId }) => {
      const document = documents.get(rendererId);
      return document === undefined ? null : { rendererId, document };
    },
    artifactProbe: failClosedArtifactProbe,
    outputDirectory: join(dataDir, "artifacts"),
    now: () => 0,
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.projectId !== undefined ? { projectId: options.projectId } : {}),
  });

  // Each harness adapter still needs a registered document before the real
  // export gate will dispatch to its instrumented process seam.
  const registry = createRendererDocumentRegistry();
  const connection = openProjectStore(join(dataDir, "store.sqlite"));
  try {
    const store = createRendererDocumentStore(connection, join(dataDir, "cas"), registry);
    for (const [rendererId, kind] of [
      ["canvas", "canvas-scene"],
      ["remotion", "remotion-composition"],
    ] as const) {
      registry.register({ rendererId, kind, versions: ["1"], validate: () => undefined });
      const { ref } = store.putRendererDocument({
        projectId: runtime.projectId,
        rendererId,
        kind,
        version: "1",
        bytes: Buffer.from(`n10-04-${rendererId}-fixture`),
        trustedSource: "security-regression-harness",
      });
      documents.set(rendererId, { kind, ref });
    }
  } finally {
    connection.close();
  }

  const client = createRpcClient();
  const server = serveStdioJsonRpc({
    dispatcher: runtime.dispatcher,
    input: client.input,
    output: client.output,
  });

  return {
    dataDir,
    client,
    runtime,
    server,
    exportSeam,
    async close() {
      server.stop();
      await runtime.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
