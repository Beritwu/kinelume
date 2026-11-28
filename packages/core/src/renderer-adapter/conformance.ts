// N05-01 Renderer Adapter Interface — conformance helpers.
//
// Sources of truth:
//   - Node doc docs/construction/N05-rendering-export/N05-01-renderer-adapter-interface.md
//     §10 (anti-false-declaration test) and §11 Acceptance Criterion 3.
//   - docs/construction/ARCHITECTURE.md §2.2 AI-09: deterministic renderer
//     selection can only trust a capability declaration that matches what the
//     adapter actually implements.
//
// These helpers are runtime checks over the contract in ./contract.js. They do
// NOT invoke any rendering method (so a Canvas adapter can be conformance-checked
// without launching a headless browser) and they NEVER redefine an N04 primitive.
//
// N05-01-FIX-01-R3: the runtime output-kind check is no longer an optional
// consumer-side convention. `RendererAdapter`'s method/mode → output-kind binding
// is enforced at a single, non-bypassable access entry:
//   - {@link resolveRendererAdapter} is the ONLY supported way to turn an
//     arbitrary/foreign adapter value into a usable {@link RendererAdapter}. It
//     structurally validates, asserts capability conformance, and returns a
//     kind-enforcing adapter whose render methods refuse a wrong-variant output
//     with a structured diagnostic.
//   - Adapters produced by {@link resolveRendererAdapter} are branded in a
//     module-private {@link ENFORCED_ADAPTERS} WeakSet. The conformance/selection
//     TRUST gate ({@link checkRendererAdapterConformance} /
//     {@link assertRendererAdapterConformance}) reports `ok: false` for any
//     adapter that did not pass through that entry — so an unwrapped foreign
//     adapter can no longer be declared conformant (the R2 FAIL).

import { createDiagnostic, type DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";

import {
  PREVIEW_MODES,
  type AdapterCapabilities,
  type AdapterOutput,
  type FramesAdapterOutput,
  type PreviewMode,
  type RendererAdapter,
  type StillAdapterOutput,
  type VideoAdapterOutput,
} from "./contract.js";

/** A single declared-vs-implemented capability discrepancy. */
export interface AdapterCapabilityMismatch {
  readonly capability: keyof AdapterCapabilities;
  readonly declared: boolean;
  readonly implemented: boolean;
  readonly message: string;
}

/** Raised when a capability declaration does not match the implemented methods. */
export class RendererAdapterConformanceError extends Error {
  readonly mismatches: readonly AdapterCapabilityMismatch[];

  constructor(mismatches: readonly AdapterCapabilityMismatch[]) {
    const detail = mismatches
      .map((m) => `${m.capability}: declared ${String(m.declared)}, implemented ${String(m.implemented)}`)
      .join("; ");
    super(`RendererAdapter capability declaration does not match implementation — ${detail}`);
    this.name = "RendererAdapterConformanceError";
    this.mismatches = mismatches;
  }
}

/**
 * The exact {@link AdapterOutput} discriminant each {@link RendererAdapter} mode
 * must produce (node §6.1/§6.2, §11 AC1/AC3 "形态对应"):
 * `renderStill` → `still`, `renderRange` → `frames`, `renderVideo` → `video`.
 */
export const ADAPTER_MODE_OUTPUT_KIND = {
  still: "still",
  range: "frames",
  video: "video",
} as const satisfies Record<"still" | "range" | "video", AdapterOutput["kind"]>;

/** The three {@link RendererAdapter} output modes. */
export type AdapterMode = keyof typeof ADAPTER_MODE_OUTPUT_KIND;

/** The method backing each mode (for diagnostics only). */
const ADAPTER_MODE_METHOD: Record<AdapterMode, string> = {
  still: "renderStill",
  range: "renderRange",
  video: "renderVideo",
};

/** Stable diagnostic code for a method that resolved to the wrong output variant. */
export const RENDERER_ADAPTER_OUTPUT_KIND_MISMATCH = "RENDERER_ADAPTER_OUTPUT_KIND_MISMATCH";

/** Stable diagnostic code for a trust-gate rejection of an un-enforced adapter. */
export const RENDERER_ADAPTER_NOT_KIND_ENFORCED = "RENDERER_ADAPTER_NOT_KIND_ENFORCED";

/**
 * Raised when a render method resolves to an {@link AdapterOutput} of the wrong
 * variant. Carries a structured N04-04 {@link DiagnosticEnvelope} so a consumer
 * (N05-03/N05-07) can surface the failure without parsing the message string.
 */
export class RendererAdapterOutputKindError extends Error {
  readonly mode: AdapterMode;
  readonly expected: AdapterOutput["kind"];
  readonly received: unknown;
  readonly diagnostic: DiagnosticEnvelope;

  constructor(mode: AdapterMode, received: unknown) {
    const expected = ADAPTER_MODE_OUTPUT_KIND[mode];
    super(
      `RendererAdapter.${ADAPTER_MODE_METHOD[mode]} must resolve to an AdapterOutput of kind "${expected}", received kind "${String(received)}"`,
    );
    this.name = "RendererAdapterOutputKindError";
    this.mode = mode;
    this.expected = expected;
    this.received = received;
    this.diagnostic = createDiagnostic({
      phase: "capture",
      severity: "error",
      code: RENDERER_ADAPTER_OUTPUT_KIND_MISMATCH,
      message: `RendererAdapter.${ADAPTER_MODE_METHOD[mode]} resolved to output kind "${String(received)}"; expected "${expected}"`,
      rendererSpecific: { mode, expected, received: String(received) },
    });
  }
}

/**
 * Raised when an adapter is offered to the trust gate without having passed
 * through the single kind-enforcing access entry {@link resolveRendererAdapter}.
 * Carries a structured N04-04 {@link DiagnosticEnvelope}.
 */
export class RendererAdapterEnforcementError extends Error {
  readonly diagnostic: DiagnosticEnvelope;

  constructor(message: string) {
    super(message);
    this.name = "RendererAdapterEnforcementError";
    this.diagnostic = createDiagnostic({
      phase: "capture",
      severity: "error",
      code: RENDERER_ADAPTER_NOT_KIND_ENFORCED,
      message,
    });
  }
}

/** The {@link AdapterOutput} discriminant required for a given mode. */
export function expectedOutputKindFor(mode: AdapterMode): AdapterOutput["kind"] {
  return ADAPTER_MODE_OUTPUT_KIND[mode];
}

/**
 * Runtime binding of method/mode → output kind (node §6.1/§6.2, §11 AC1/AC3).
 *
 * TypeScript types are erased at the JS boundary, so an adapter received as
 * `unknown` can still resolve to the wrong variant. Call this on a render
 * method's output to fail closed. `output` is accepted structurally so the check
 * also works on values that never crossed a type-checked boundary.
 *
 * @throws {RendererAdapterOutputKindError} when the kind does not match the mode.
 */
export function assertAdapterOutputKind(
  mode: AdapterMode,
  output: { readonly kind: unknown },
): void {
  if (output.kind !== ADAPTER_MODE_OUTPUT_KIND[mode]) {
    throw new RendererAdapterOutputKindError(mode, output.kind);
  }
}

/**
 * Module-private brand for adapters produced by {@link resolveRendererAdapter}.
 *
 * A `WeakSet` (not a symbol property) is used on purpose: a symbol key is
 * enumerable via `Object.getOwnPropertySymbols` and could be copied onto an
 * arbitrary object, whereas membership here is unforgeable from outside the
 * module — the same non-bypassable-boundary device used by N05-06-FIX-01-R3.
 */
const ENFORCED_ADAPTERS = new WeakSet<object>();

/** True only for adapters returned by {@link resolveRendererAdapter}. */
export function isKindEnforcedAdapter(value: unknown): value is RendererAdapter {
  return typeof value === "object" && value !== null && ENFORCED_ADAPTERS.has(value);
}

/**
 * Build a kind-enforcing adapter around a structurally valid {@link RendererAdapter}.
 *
 * Every render method asserts its output's discriminant via
 * {@link assertAdapterOutputKind} before returning, so a foreign adapter that
 * resolves to the wrong variant can never leak it to a consumer.
 */
function createKindEnforcedAdapter(adapter: RendererAdapter): RendererAdapter {
  const renderVideo = adapter.renderVideo;
  const enforced: RendererAdapter = {
    rendererId: adapter.rendererId,
    rendererVersion: adapter.rendererVersion,
    capabilities: adapter.capabilities,
    async renderStill(frame, params): Promise<StillAdapterOutput> {
      const output = await adapter.renderStill(frame, params);
      assertAdapterOutputKind("still", output);
      return output;
    },
    async renderRange(startFrame, endFrame, params): Promise<FramesAdapterOutput> {
      const output = await adapter.renderRange(startFrame, endFrame, params);
      assertAdapterOutputKind("range", output);
      return output;
    },
    ...(renderVideo !== undefined
      ? {
          async renderVideo(params): Promise<VideoAdapterOutput> {
            const output = await renderVideo.call(adapter, params);
            assertAdapterOutputKind("video", output);
            return output;
          },
        }
      : {}),
  };
  ENFORCED_ADAPTERS.add(enforced);
  return enforced;
}

/**
 * The single mandatory access entry for a {@link RendererAdapter}.
 *
 * Any adapter value that crosses an untyped (JS/plugin) boundary MUST be passed
 * through this function before it may be trusted or rendered:
 *   1. structural validation ({@link isRendererAdapter}) — else `TypeError`;
 *   2. capability conformance ({@link assertAdapterCapabilitiesMatchImplementation})
 *      — a false `still`/`range`/`video` declaration is rejected;
 *   3. the returned adapter has per-call output-kind enforcement installed and
 *      is branded, which is what the trust gate recognises.
 *
 * Passing an already-enforced adapter returns it unchanged (idempotent), so
 * composing the entry is safe.
 *
 * @throws {TypeError} when `value` is not structurally a {@link RendererAdapter}.
 * @throws {RendererAdapterConformanceError} when the capability declaration is false.
 */
export function resolveRendererAdapter(value: unknown): RendererAdapter {
  if (isKindEnforcedAdapter(value)) {
    return value;
  }
  if (!isRendererAdapter(value)) {
    throw new TypeError("resolveRendererAdapter: value is not a RendererAdapter");
  }
  assertAdapterCapabilitiesMatchImplementation(value);
  return createKindEnforcedAdapter(value);
}

/**
 * The capabilities an adapter actually implements, derived from method presence.
 *
 * `still`/`range` are required by node §6.1, so they read `true` for any object
 * satisfying {@link RendererAdapter}; the helper still reports them so a
 * `declared: false` on a required method is caught as a false declaration.
 */
export function implementedCapabilities(adapter: RendererAdapter): AdapterCapabilities {
  return {
    still: typeof adapter.renderStill === "function",
    range: typeof adapter.renderRange === "function",
    video: typeof adapter.renderVideo === "function",
  };
}

/** Compare a declared capability object against the implemented methods. */
export function capabilityMismatches(
  adapter: RendererAdapter,
): readonly AdapterCapabilityMismatch[] {
  const implemented = implementedCapabilities(adapter);
  const declared = adapter.capabilities;
  const mismatches: AdapterCapabilityMismatch[] = [];
  for (const capability of ["still", "range", "video"] as const) {
    if (declared[capability] !== implemented[capability]) {
      mismatches.push({
        capability,
        declared: declared[capability],
        implemented: implemented[capability],
        message: `declared ${capability}=${String(declared[capability])} but ${capability} is ${implemented[capability] ? "implemented" : "not implemented"}`,
      });
    }
  }
  return mismatches;
}

/**
 * Assert that an adapter's capability declaration matches its implementation.
 *
 * This is the capability-only component of the full conformance gate; it does
 * NOT check output-kind enforcement (that is {@link assertRendererAdapterConformance}).
 *
 * @throws {RendererAdapterConformanceError} when any boolean is wrong.
 */
export function assertAdapterCapabilitiesMatchImplementation(adapter: RendererAdapter): void {
  const mismatches = capabilityMismatches(adapter);
  if (mismatches.length > 0) {
    throw new RendererAdapterConformanceError(mismatches);
  }
}

/** Result of a non-throwing adapter conformance check. */
export interface AdapterConformanceResult {
  readonly ok: boolean;
  readonly mismatches: readonly AdapterCapabilityMismatch[];
  /** True only for adapters obtained through {@link resolveRendererAdapter}. */
  readonly outputKindEnforced: boolean;
}

/**
 * Non-throwing conformance/selection trust check (for selection-time validation).
 *
 * `ok` requires BOTH a truthful capability declaration AND output-kind
 * enforcement. An unwrapped foreign adapter is therefore never conformant, even
 * when its declared capabilities happen to match its methods.
 */
export function checkRendererAdapterConformance(adapter: RendererAdapter): AdapterConformanceResult {
  const mismatches = capabilityMismatches(adapter);
  const outputKindEnforced = isKindEnforcedAdapter(adapter);
  return {
    ok: mismatches.length === 0 && outputKindEnforced,
    mismatches,
    outputKindEnforced,
  };
}

/**
 * Throwing form of the full conformance gate.
 *
 * @throws {RendererAdapterConformanceError} when the capability declaration is false.
 * @throws {RendererAdapterEnforcementError} when the adapter did not pass through
 *   {@link resolveRendererAdapter} and therefore carries no output-kind enforcement.
 */
export function assertRendererAdapterConformance(adapter: RendererAdapter): void {
  const result = checkRendererAdapterConformance(adapter);
  if (result.ok) {
    return;
  }
  if (result.mismatches.length > 0) {
    throw new RendererAdapterConformanceError(result.mismatches);
  }
  throw new RendererAdapterEnforcementError(
    `${adapter.rendererId} is not a kind-enforced RendererAdapter; obtain it through resolveRendererAdapter`,
  );
}

/**
 * Minimal structural type guard for {@link RendererAdapter}.
 *
 * Verifies the identity fields, a well-formed capability object and the required
 * methods are present. It does not deep-validate method behavior; the mode
 * conformance helpers above cover the capability/implementation agreement.
 */
export function isRendererAdapter(value: unknown): value is RendererAdapter {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  const capabilities = candidate.capabilities;
  if (typeof capabilities !== "object" || capabilities === null) {
    return false;
  }
  const caps = capabilities as Record<string, unknown>;
  return (
    typeof candidate.rendererId === "string" &&
    candidate.rendererId.length > 0 &&
    typeof candidate.rendererVersion === "string" &&
    typeof caps.still === "boolean" &&
    typeof caps.range === "boolean" &&
    typeof caps.video === "boolean" &&
    typeof candidate.renderStill === "function" &&
    typeof candidate.renderRange === "function"
  );
}

/**
 * Validate the AI-06 fields of a preview-mode value at a runtime boundary.
 *
 * Returns the value unchanged when it is one of the frozen {@link PREVIEW_MODES};
 * throws {@link RangeError} otherwise.
 */
export function validatePreviewMode(value: unknown): PreviewMode {
  if (!PREVIEW_MODES.includes(value as PreviewMode)) {
    throw new RangeError(
      `preview_mode must be one of ${PREVIEW_MODES.join(", ")}, received ${String(value)}`,
    );
  }
  return value as PreviewMode;
}

/** Re-exported so consumers can validate a hash without importing ./contract.js. */
export { isContentHash } from "./contract.js";
