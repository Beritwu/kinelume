// FP16-preview-delivery-separation — the production in-process preview render port.
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP16-preview-delivery-separation.md §6.1
//     (mode=preview produces frames in-process, no kinocut export stage),
//     ACR-FACTORY-FP16-001 §6 item 1 (preview = bundle + restricted browser via the
//     EXISTING FP09/FP10 component host and network isolation, without the export stage).
//   - docs/construction/ARCHITECTURE.md §2.4 AI-18 (hot preview stays in-process; frame
//     bytes never cross a message boundary), §3 I-13 (kinocut is the sole FFmpeg call
//     point — this port never spawns a process).
//
// This is NOT a second render stack. It reuses the SAME components the delivery path uses:
// the real native Chrome CDP adapter factory (the single composition host, P02), its restricted
// browser/network isolation, the same FP02 document resolver, and the same N05-03
// selection. The preview path differs in exactly two ways required by the ACR:
//   1. it writes into an EPHEMERAL per-call directory under the preview root (removed by the
//      caller), never the delivery output root; and
//   2. it stops after the in-process frame sequence — there is no export invoker call, no
//      receipt, no content-addressed delivery write.
// The only file this module touches outside the composition root's own preview directory is
// the Core-owned render materialization root (reused, self-cleaning per FP04).
import { mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import {
  CORE_HOST_ID,
  createMaterializingRenderStep,
  selectRenderer,
  type AdapterOutput,
  type FramesAdapterOutput,
  type PreviewRenderPort,
  type PreviewRenderRequest,
  type PreviewRenderResult,
  type RendererDocumentResolvePort,
  type RenderStepContext,
} from "@motion/core";
import {
  DEFAULT_NATIVE_MAX_FRAMES,
  DEFAULT_NATIVE_TIMEOUT_MS,
} from "@motion/renderer-native/contracts";
import { createDefaultNativeHostDocument } from "@motion/renderer-native/host-document";
import { createNativeFrameLocator } from "@motion/renderer-native/frame-locator";
import { createNativeRendererAdapter } from "@motion/renderer-native/native-adapter";

/** The assembly inputs the composition root owns for the preview render port. */
export interface PreviewRenderAssembly {
  /** Core/host-owned root every ephemeral per-preview directory lives under. */
  readonly previewRoot: string;
  /** Core-owned render materialization root (same I-3 discipline as the delivery path). */
  readonly materializationRoot: string;
  /** The FP02 dereference port (the same `resolveRendererDocument` the delivery render step uses). */
  readonly resolveDocument: RendererDocumentResolvePort;
}

/**
 * Build the production preview render port.
 *
 * The returned port renders one preview frame sequence in-process via the real
 * native Chrome CDP adapter and returns the adapter output plus the ephemeral
 * work directory. The caller (the facade) records the output into the preview
 * session and removes the work directory in a `finally`; this port also removes
 * it on its own failure path so a thrown render never leaves frames behind.
 */
export function createDefaultPreviewRender(assembly: PreviewRenderAssembly): PreviewRenderPort {
  mkdirSync(assembly.previewRoot, { recursive: true });
  mkdirSync(assembly.materializationRoot, { recursive: true });

  return async (request: PreviewRenderRequest): Promise<PreviewRenderResult> => {
    const workDirectory = await mkdtemp(join(assembly.previewRoot, "session-"));
    // Everything below can throw synchronously (adapter factory, locator,
    // document construction), so the whole per-request setup lives inside the
    // cleanup scope — a setup failure must not leak the ephemeral directory.
    try {
      // Core selects through its frozen composition-host id, so the native
      // adapter records that id while the engine is the native Chrome CDP renderer.
      const adapter = createNativeRendererAdapter({
        outputRoot: workDirectory,
        rendererId: CORE_HOST_ID,
        document: createDefaultNativeHostDocument(),
        timeoutMs: DEFAULT_NATIVE_TIMEOUT_MS,
        maxFrames: DEFAULT_NATIVE_MAX_FRAMES,
      });

      const realLocator = createNativeFrameLocator(workDirectory);
      // Capture the real in-process adapter output through the locator seam the FP04 render
      // step already calls — no materialization logic is duplicated here.
      const capture: { output?: FramesAdapterOutput } = {};
      const step = createMaterializingRenderStep({
        resolveDocument: assembly.resolveDocument,
        materializationRoot: assembly.materializationRoot,
        locateArtifacts: (input) => {
          capture.output = input.output;
          return realLocator(input);
        },
        maxConcurrency: 1,
      });

      const selection = await selectRenderer(request.requirement, {
        adapters: [adapter],
        ...(request.capabilityOverride !== undefined
          ? { capabilityOverride: request.capabilityOverride }
          : {}),
      });
      if (!selection.matched || selection.adapter === null) {
        throw new Error(
          `preview render could not select a renderer for requirement ${JSON.stringify(request.requirement)}`,
        );
      }
      const context: RenderStepContext = {
        projectId: request.projectId,
        shotId: request.shotId,
        revisionId: request.revisionId,
        declaredDocument: request.declaredDocument,
        time: { startFrame: 0, durationInFrames: request.durationInFrames },
        config: request.config,
        seed: request.seed,
        // FP18: forward the caller-resolved capability-effect props so a preview
        // reflects the current revision's adjusted parameters (delivery-path parity).
        ...(request.effectInputProps !== undefined
          ? { effectInputProps: request.effectInputProps }
          : {}),
      };
      await step(selection, context);
      if (capture.output === undefined) {
        throw new Error("the preview render produced no in-process adapter output.");
      }
      const output: AdapterOutput = capture.output;
      return { output, workDirectory };
    } catch (error) {
      await rm(workDirectory, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  };
}
