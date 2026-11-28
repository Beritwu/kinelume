// FP22-farm-quota-gpu-policy — the GL/software backend posture carried by an
// adapter's AI-06 metadata and fed into the existing AI-11 derived cache key
// (ACR-FACTORY-FP22-001 §6 item 5; approval condition "hardware-backend output
// is NOT reference_eligible").
//
// This module fixes only the renderer-NEUTRAL posture value and its two rules:
//
//   1. The posture travels in the AI-11 key through the EXISTING `params` slot
//      (the ACR authorises exactly the `params`/toolchain-version slot — the key
//      SHAPE is unchanged, only the content of `params` gains two keys), exactly
//      as FP09 kept the key shape unchanged while changing what the
//      `rendererId`/`rendererVersion` slots carry. No new key slot is added.
//   2. `reference_eligible` follows the posture: only an explicit SOFTWARE
//      backend may claim cross-machine determinism, so a hardware backend's
//      output is `reference_eligible=false` for cross-machine reference. This is
//      the owner-approved scope; the frozen `referenceEligibleFor(previewMode)`
//      remains untouched and is ANDed with the posture here.
//
// The concrete backend detection (reusing the FP11 GL verifier) and the concrete
// pinned/software posture values live in the renderer package; `@motion/core`
// must not import a concrete renderer (ARCHITECTURE.md §9).

import { referenceEligibleFor, type PreviewMode } from "./contract.js";

/** The two GL backend classes (ACR-FACTORY-FP22-001 §6 item 5). */
export const GL_BACKENDS = ["hardware", "software"] as const;

/** Compile-time union derived from {@link GL_BACKENDS}. */
export type GlBackend = (typeof GL_BACKENDS)[number];

/** Runtime membership test for {@link GlBackend}. */
export function isGlBackend(value: unknown): value is GlBackend {
  return typeof value === "string" && (GL_BACKENDS as readonly string[]).includes(value);
}

/** Canonical `sha256:<64 lowercase hex>` form, matching the AI-11 content hash. */
export const BACKEND_FINGERPRINT_PATTERN = /^sha256:[0-9a-f]{64}$/;

/** True when `value` is a canonical backend fingerprint. */
export function isBackendFingerprint(value: unknown): value is string {
  return typeof value === "string" && BACKEND_FINGERPRINT_PATTERN.test(value);
}

/**
 * The recorded backend posture of one render (ACR-FACTORY-FP22-001 §6 item 5).
 *
 * `glBackend` is the class; `backendFingerprint` is a `sha256:` identity of the
 * live GL renderer string (or of the pinned backend configuration), so a
 * backend change is a key change and a software frame can never share a cache
 * entry with a hardware one.
 */
export interface BackendPosture {
  readonly glBackend: GlBackend;
  readonly backendFingerprint: string;
}

/** Runtime structural validation for {@link BackendPosture}. */
export function isBackendPosture(value: unknown): value is BackendPosture {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return isGlBackend(candidate.glBackend) && isBackendFingerprint(candidate.backendFingerprint);
}

/** Fail-closed validation that `value` is a well-formed {@link BackendPosture}. */
export function assertBackendPosture(value: unknown): asserts value is BackendPosture {
  if (typeof value !== "object" || value === null) {
    throw new TypeError(`backend posture must be an object, got ${JSON.stringify(value)}.`);
  }
  const candidate = value as Record<string, unknown>;
  if (!isGlBackend(candidate.glBackend)) {
    throw new TypeError(
      `backend posture glBackend must be one of ${JSON.stringify(GL_BACKENDS)}, got ` +
        `${JSON.stringify(candidate.glBackend)}.`,
    );
  }
  if (!isBackendFingerprint(candidate.backendFingerprint)) {
    throw new TypeError(
      `backend posture backendFingerprint must match ${BACKEND_FINGERPRINT_PATTERN}, got ` +
        `${JSON.stringify(candidate.backendFingerprint)}.`,
    );
  }
}

/**
 * The two parameter keys the posture contributes to the AI-11 key's `params`
 * slot. These are content keys inside the open `params` object, NOT new named
 * slots of the key: the canonical key shape stays
 * `{renderedInputs, rendererId, rendererVersion, toolchainVersion, params, seed}`.
 */
export const BACKEND_POSTURE_PARAM_KEYS = Object.freeze({
  glBackend: "glBackend",
  backendFingerprint: "backendFingerprint",
});

/** The `params` fragment that carries a validated posture. */
export function backendPostureParams(posture: BackendPosture): Record<string, unknown> {
  assertBackendPosture(posture);
  return {
    [BACKEND_POSTURE_PARAM_KEYS.glBackend]: posture.glBackend,
    [BACKEND_POSTURE_PARAM_KEYS.backendFingerprint]: posture.backendFingerprint,
  };
}

/**
 * Merge a backend posture into an existing AI-11 `params` object.
 *
 * The returned object is the SAME `params` slot content with two extra keys, so
 * `computeDerivedCacheKey` re-keys on the backend while the key's named slots and
 * their order are unchanged (ACR-FACTORY-FP22-001 §6 item 5, consistent with
 * FP09).
 */
export function withBackendPosture(
  params: Readonly<Record<string, unknown>>,
  posture: BackendPosture,
): Record<string, unknown> {
  return { ...params, ...backendPostureParams(posture) };
}

/**
 * The AI-06 `reference_eligible` value under a backend posture.
 *
 * Frozen rule (ACR-FACTORY-FP22-001 §6 item 5 + approval condition): a hardware
 * backend may claim only same-machine determinism, so its output is
 * `reference_eligible=false` for cross-machine reference; only an explicit
 * software backend keeps the frozen preview-mode-derived eligibility. The frozen
 * per-preview-mode rule is reused unchanged: `approximate_live` is never
 * eligible.
 */
export function referenceEligibleForBackend(
  previewMode: PreviewMode,
  glBackend: GlBackend,
): boolean {
  return referenceEligibleFor(previewMode) && glBackend === "software";
}
