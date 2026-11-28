// FP30-untrusted-ingest-isolation — the branded isolation call context
// (ACR-FACTORY-FP30-001 §6 item 1: "assertIsolated(callContext)").
//
// A {@link CallContext} is an unforgeable token minted only by the isolation host
// when a job has completed inside the sandbox and its outputs have re-entered CAS.
// Dependents (FP32/FP33/FP35/FP29) call {@link assertIsolated} with the context
// they receive from a gated result; a missing or forged context fails closed with
// `ISOLATION_REQUIRED` (I-1/I-2: the context is never model-constructible).
import { IsolationError } from "./errors.js";

/** Module-private brand: the only way to obtain a valid context is {@link mintCallContext}. */
const CALL_CONTEXT_BRAND: unique symbol = Symbol("motion.isolation.call-context");

/** An unforgeable token proving the caller crossed the isolation gate. */
export interface CallContext {
  readonly [CALL_CONTEXT_BRAND]: true;
  /** The isolation host id that minted this context (audit only). */
  readonly hostId: string;
  /** The job id this context was minted for. */
  readonly jobId: string;
}

const MINTED_CONTEXTS = new WeakSet<object>();

/**
 * Mint a fresh, unforgeable {@link CallContext}. Only the isolation host calls
 * this; it is deliberately NOT exported from the package root, so no caller or
 * model can fabricate a context (I-1/I-2).
 */
export function mintCallContext(hostId: string, jobId: string): CallContext {
  const context: CallContext = {
    [CALL_CONTEXT_BRAND]: true,
    hostId,
    jobId,
  };
  MINTED_CONTEXTS.add(context);
  return context;
}

/** True when `value` is a genuine minted {@link CallContext}. */
export function isCallContext(value: unknown): value is CallContext {
  if (typeof value !== "object" || value === null) return false;
  if (!(CALL_CONTEXT_BRAND in value)) return false;
  return MINTED_CONTEXTS.has(value);
}

/**
 * Assert that `context` is a genuine {@link CallContext}; throws
 * `ISOLATION_REQUIRED` otherwise. Dependents call this at the top of any entry
 * point that consumes isolated output (node document §10 negative: calling a
 * dependent entry point without the gate returns `ISOLATION_REQUIRED`).
 */
export function assertIsolated(context: unknown): asserts context is CallContext {
  if (!isCallContext(context)) {
    throw new IsolationError(
      "ISOLATION_REQUIRED",
      "isolated output must be consumed through a gated call context; " +
        "no valid isolation call context was provided.",
    );
  }
}
