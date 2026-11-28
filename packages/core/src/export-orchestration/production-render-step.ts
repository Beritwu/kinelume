// FP04-production-assembly-renderstep — the document-driven production RenderStep
// (ACR-FACTORY-FP04-001 §6 items 2 and 6).
//
// The order is fixed and fail-closed:
//
//   1. resolve the Shot's declared `{ref, kind}` through the injected FP02
//      resolver (with the expected rendererId/kind), never reading bytes from
//      the declaration;
//   2. write the verified bytes ONCE into a fresh per-render directory under the
//      Core-owned materialization root (I-3: realpath + prefix lock, write once,
//      read-only after write, size within the FP02 ceiling);
//   3. hand the adapter ONLY the resulting Core document handle — never a CAS
//      path and never a model-supplied path;
//   4. render the Shot's frame range through the selected adapter;
//   5. remove the per-render directory in a `finally`, on success, failure,
//      timeout and crash alike.
//
// The executed-document evidence is read from the resolver result and is never
// copied from the declaration. FP02's eight error codes pass through unchanged
// as the refusal reason; render-stage failures use their own structured codes.
//
// Aggregate concurrency defaults to 1 (I-4/I-14): the process renders one Shot
// at a time unless the composition root raises the limit from the environment.
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

import type { FramesAdapterOutput } from "../renderer-adapter/index.js";
import type { RendererAdapter } from "../renderer-adapter/index.js";
import { isContentHash } from "../renderer-adapter/index.js";
import type {
  ExecutedDocument,
  RenderedArtifact,
  RenderStep,
  RenderStepContext,
  RenderStepResult,
} from "./contract.js";
import { RenderStepError, readStructuredErrorCode } from "./render-step-error.js";

/** Default I-4 byte ceiling for one materialized renderer document. */
export const DEFAULT_MATERIALIZATION_MAX_BYTES = 8 * 1024 * 1024;

/** Default aggregate render concurrency (one render at a time, I-4/I-14). */
export const DEFAULT_RENDER_CONCURRENCY = 1;

/** The Core-controlled result of resolving a renderer document (FP02 shape). */
export interface ResolvedDocumentBytes {
  readonly ref: string;
  readonly kind: string;
  readonly version: string;
  readonly admissionId: number;
  readonly bytes: Uint8Array;
}

/** Input of {@link RendererDocumentResolvePort}. */
export interface RendererDocumentResolveRequest {
  readonly projectId: string;
  readonly ref: string;
  readonly expected?: {
    readonly rendererId?: string;
    readonly kind?: string;
    readonly version?: string;
  };
}

/**
 * The injected FP02 dereference port.
 *
 * `createRendererDocumentStore(...).resolveRendererDocument` satisfies this
 * structurally; `@motion/core` never imports a CAS path and never learns the
 * CAS layout (ACR-FACTORY-FP02-001 §6.6).
 */
export type RendererDocumentResolvePort = (
  request: RendererDocumentResolveRequest,
) => ResolvedDocumentBytes;

/**
 * Maps a selected renderer's frame-sequence output to on-disk artifacts.
 *
 * The N05-01 output carries content hashes only (AI-05/AI-18), so the concrete
 * layout of the materialized frames is renderer knowledge. The composition root
 * supplies the locator that matches the adapter it registered (the default
 * Remotion locator is exported by `@motion/renderer-remotion`). A frame the
 * adapter reported but the locator cannot point to is a fail-closed
 * `artifact-missing`.
 */
export type RenderStepArtifactLocator = (input: {
  readonly selection: { readonly adapter: RendererAdapter };
  readonly output: FramesAdapterOutput;
  readonly context: RenderStepContext;
}) => readonly RenderedArtifact[];

/** Options for {@link createMaterializingRenderStep}. */
export interface MaterializingRenderStepOptions {
  /** The single FP02 dereference port (resolve with expected). */
  readonly resolveDocument: RendererDocumentResolvePort;
  /** Core-owned root directory every per-render materialization lives under (I-3). */
  readonly materializationRoot: string;
  /** Maps adapter frame output to on-disk artifacts (see {@link RenderStepArtifactLocator}). */
  readonly locateArtifacts: RenderStepArtifactLocator;
  /** I-4 byte ceiling for one materialized document; defaults to 8 MiB. */
  readonly maxDocumentBytes?: number;
  /** I-4/I-14 aggregate concurrency; defaults to 1. */
  readonly maxConcurrency?: number;
  /** Materialized entry file name; defaults to `entry.ts`. */
  readonly entryFileName?: string;
}

/** A minimal FIFO concurrency gate (no external dependency). */
function createConcurrencyGate(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiters: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) {
      await new Promise<void>((release) => waiters.push(release));
    }
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      const next = waiters.shift();
      if (next !== undefined) {
        next();
      }
    }
  };
}

function isWithinRoot(child: string, root: string): boolean {
  const rel = relative(root, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Create the production, document-driven RenderStep.
 *
 * The returned step never evaluates document code, never accepts a
 * model-supplied path, and never leaks a CAS path to the adapter.
 */
export function createMaterializingRenderStep(
  options: MaterializingRenderStepOptions,
): RenderStep {
  if (!isAbsolute(options.materializationRoot)) {
    throw new TypeError(
      `materializationRoot must be an absolute path, got ${JSON.stringify(options.materializationRoot)}.`,
    );
  }
  const materializationRoot = resolve(options.materializationRoot);
  const maxDocumentBytes = options.maxDocumentBytes ?? DEFAULT_MATERIALIZATION_MAX_BYTES;
  const maxConcurrency = options.maxConcurrency ?? DEFAULT_RENDER_CONCURRENCY;
  const entryFileName = options.entryFileName ?? "entry.ts";
  if (!Number.isSafeInteger(maxDocumentBytes) || maxDocumentBytes <= 0) {
    throw new TypeError("maxDocumentBytes must be a positive safe integer.");
  }
  if (!Number.isSafeInteger(maxConcurrency) || maxConcurrency < 1) {
    throw new TypeError("maxConcurrency must be a positive safe integer.");
  }
  const gate = createConcurrencyGate(maxConcurrency);

  function resolveDeclaredDocument(
    adapter: RendererAdapter,
    context: RenderStepContext,
  ): ResolvedDocumentBytes {
    const declared = context.declaredDocument;
    let resolved: ResolvedDocumentBytes;
    try {
      resolved = options.resolveDocument({
        projectId: context.projectId,
        ref: declared.ref,
        expected: { rendererId: adapter.rendererId, kind: declared.kind },
      });
    } catch (error) {
      const code = readStructuredErrorCode(error) ?? "render-document-refused";
      throw new RenderStepError(
        code,
        `the declared renderer document ${JSON.stringify(declared.ref)} could not be resolved: ` +
          `${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!isContentHash(resolved.ref)) {
      throw new RenderStepError(
        "render-document-refused",
        `the resolver returned a non-canonical document ref ${JSON.stringify(resolved.ref)}.`,
      );
    }
    if (resolved.bytes.byteLength > maxDocumentBytes) {
      throw new RenderStepError(
        "materialization-over-quota",
        `resolved document ${resolved.ref} is ${resolved.bytes.byteLength} bytes, over the ` +
          `${maxDocumentBytes}-byte materialization ceiling (I-4).`,
      );
    }
    return resolved;
  }

  async function materializeEntryPoint(
    root: string,
    bytes: Uint8Array,
  ): Promise<{ readonly dir: string; readonly entryPoint: string }> {
    // `mkdtemp` refuses to reuse an existing name and creates the directory
    // with a fresh random suffix under the Core-owned root.
    const dir = await mkdtemp(join(root, "render-"));
    // I-3 prefix lock: the freshly created directory must be inside the
    // canonical root (realpath + lexical containment after creation).
    if (!isWithinRoot(dir, root)) {
      await rm(dir, { recursive: true, force: true });
      throw new RenderStepError(
        "materialization-unsafe",
        `materialization directory ${dir} escaped the Core-owned root ${root} (I-3).`,
      );
    }
    const entryPoint = join(dir, entryFileName);
    // Write once ("wx" fails if the path already exists), then make read-only.
    await writeFile(entryPoint, bytes, { flag: "wx" });
    try {
      await chmod(entryPoint, 0o444);
    } catch {
      // Read-only enforcement is best-effort on platforms that do not support
      // POSIX modes; the entry point is still inside the deleted temp directory.
    }
    return { dir, entryPoint };
  }

  return async (selection, context): Promise<RenderStepResult> => {
    const adapter = selection.adapter;
    if (adapter === null) {
      throw new RenderStepError(
        "adapter-unavailable",
        "the selection exposed no adapter to render with.",
      );
    }

    return gate(async () => {
      const resolved = resolveDeclaredDocument(adapter, context);

      await mkdir(materializationRoot, { recursive: true });
      const canonicalRoot = await realpath(materializationRoot);
      const { dir, entryPoint } = await materializeEntryPoint(canonicalRoot, resolved.bytes);

      try {
        const output = await renderWithAdapter(adapter, context, {
          ref: resolved.ref,
          kind: resolved.kind,
          version: resolved.version,
          entryPoint,
        });
        const artifacts = options.locateArtifacts({ selection: { adapter }, output, context });
        if (artifacts.length === 0) {
          throw new RenderStepError(
            "artifact-missing",
            `adapter ${adapter.rendererId} produced no locatable artifacts for shot ${context.shotId}.`,
          );
        }
        const executedDocument: ExecutedDocument = {
          ref: resolved.ref,
          kind: resolved.kind,
          version: resolved.version,
          admissionId: resolved.admissionId,
        };
        return { artifacts, executedDocument };
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    });
  };
}

async function renderWithAdapter(
  adapter: RendererAdapter,
  context: RenderStepContext,
  document: {
    readonly ref: string;
    readonly kind: string;
    readonly version: string;
    readonly entryPoint: string;
  },
): Promise<FramesAdapterOutput> {
  let output;
  try {
    output = await adapter.renderRange(0, context.time.durationInFrames, {
      config: context.config,
      seed: context.seed,
      document: {
        ref: document.ref as `sha256:${string}`,
        kind: document.kind,
        version: document.version,
        entryPoint: document.entryPoint,
      },
      // FP07: forward the opaque capability-effect input contribution unchanged.
      ...(context.effectInputProps !== undefined
        ? { effectInputProps: context.effectInputProps }
        : {}),
    });
  } catch (error) {
    if (error instanceof RenderStepError) {
      throw error;
    }
    throw new RenderStepError(
      "adapter-failed",
      `renderer adapter ${adapter.rendererId} failed for shot ${context.shotId}: ` +
        `${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (output.kind !== "frames") {
    throw new RenderStepError(
      "adapter-failed",
      `renderer adapter ${adapter.rendererId} returned a ${output.kind} output where a frame ` +
        "sequence was required.",
    );
  }
  return output;
}
