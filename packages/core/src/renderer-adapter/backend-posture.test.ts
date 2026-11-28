// FP22-farm-quota-gpu-policy — the renderer-neutral backend posture rules
// (ACR-FACTORY-FP22-001 §6 item 5; approval condition "hardware-backend output is
// NOT reference_eligible").
//
// Two facts are pinned here, with the AI-11 key builder itself unchanged:
//
//   1. The posture enters the AI-11 derived cache key through the EXISTING
//      `params` slot: two postures over otherwise identical inputs produce
//      different keys, while the canonical key's named slots (and their order)
//      are byte-identical to a key built without any posture.
//   2. `reference_eligible` follows the posture: a hardware backend is never
//      reference eligible, an explicit software backend keeps the frozen
//      preview-mode-derived eligibility.
import { canonicalizeDerivedCacheKey, computeDerivedCacheKey } from "@motion/project-store";
import { describe, expect, it } from "vitest";

import {
  BACKEND_FINGERPRINT_PATTERN,
  BACKEND_POSTURE_PARAM_KEYS,
  GL_BACKENDS,
  assertBackendPosture,
  backendPostureParams,
  isBackendPosture,
  isGlBackend,
  referenceEligibleForBackend,
  withBackendPosture,
  type BackendPosture,
} from "./backend-posture.js";
import { PREVIEW_MODES } from "./contract.js";

const HARDWARE: BackendPosture = {
  glBackend: "hardware",
  backendFingerprint: `sha256:${"a".repeat(64)}`,
};
const SOFTWARE: BackendPosture = {
  glBackend: "software",
  backendFingerprint: `sha256:${"b".repeat(64)}`,
};

const RENDERED_INPUTS = {
  assetHashes: [] as readonly string[],
  rendererDocumentHash: `sha256:${"c".repeat(64)}`,
  projectRevisionHash: `sha256:${"d".repeat(64)}`,
  capabilityParamsHashes: [] as readonly string[],
};

function keyWith(params: Record<string, unknown>): string {
  return computeDerivedCacheKey({
    renderedInputs: RENDERED_INPUTS,
    rendererId: "host:remotion@4.0.533",
    rendererVersion: "component:react-component@1",
    toolchainVersion: "node-24",
    params,
    seed: 7,
  });
}

describe("withBackendPosture (AI-11 key content, shape unchanged)", () => {
  it("changes the derived cache key when the backend changes", () => {
    const base = { fps: 30, width: 320, height: 240 };
    const hw = keyWith(withBackendPosture(base, HARDWARE));
    const sw = keyWith(withBackendPosture(base, SOFTWARE));
    expect(hw).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(sw).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(hw).not.toBe(sw);
  });

  it("keeps the canonical key shape (same named slots, same order) as a posture-free key", () => {
    const base = { fps: 30 };
    const without = JSON.parse(canonicalizeDerivedCacheKey({
      renderedInputs: RENDERED_INPUTS,
      rendererId: "host:remotion@4.0.533",
      rendererVersion: "component:react-component@1",
      toolchainVersion: "node-24",
      params: base,
      seed: 7,
    })) as Record<string, unknown>;
    const withPosture = JSON.parse(canonicalizeDerivedCacheKey({
      renderedInputs: RENDERED_INPUTS,
      rendererId: "host:remotion@4.0.533",
      rendererVersion: "component:react-component@1",
      toolchainVersion: "node-24",
      params: withBackendPosture(base, HARDWARE),
      seed: 7,
    })) as Record<string, unknown>;
    // The named slots and their order are identical; only `params` content grew.
    expect(Object.keys(withPosture)).toEqual(Object.keys(without));
    const postureParams = withPosture["params"] as Record<string, unknown>;
    expect(postureParams[BACKEND_POSTURE_PARAM_KEYS.glBackend]).toBe("hardware");
    expect(postureParams[BACKEND_POSTURE_PARAM_KEYS.backendFingerprint]).toBe(
      HARDWARE.backendFingerprint,
    );
  });

  it("changes the key when only the fingerprint changes at the same backend class", () => {
    const base = { fps: 30 };
    const a = keyWith(withBackendPosture(base, HARDWARE));
    const b = keyWith(
      withBackendPosture(base, { glBackend: "hardware", backendFingerprint: `sha256:${"e".repeat(64)}` }),
    );
    expect(a).not.toBe(b);
  });
});

describe("referenceEligibleForBackend (ACR approval condition)", () => {
  it("is false for every preview mode on a hardware backend", () => {
    for (const mode of PREVIEW_MODES) {
      expect(referenceEligibleForBackend(mode, "hardware")).toBe(false);
    }
  });

  it("keeps the frozen preview-mode rule on an explicit software backend", () => {
    expect(referenceEligibleForBackend("same_pipeline_lowq", "software")).toBe(true);
    expect(referenceEligibleForBackend("same_backend_lowres", "software")).toBe(true);
    expect(referenceEligibleForBackend("approximate_live", "software")).toBe(false);
  });
});

describe("backend posture validation", () => {
  it("accepts well-formed postures and rejects malformed ones", () => {
    expect(isBackendPosture(HARDWARE)).toBe(true);
    expect(isBackendPosture(SOFTWARE)).toBe(true);
    expect(isBackendPosture({ glBackend: "gpu", backendFingerprint: HARDWARE.backendFingerprint })).toBe(false);
    expect(isBackendPosture({ glBackend: "hardware", backendFingerprint: "nope" })).toBe(false);
    expect(isBackendPosture(null)).toBe(false);
    expect(() => assertBackendPosture(HARDWARE)).not.toThrow();
    expect(() => assertBackendPosture({ glBackend: "hardware", backendFingerprint: "x" })).toThrow();
    expect(() => backendPostureParams({ glBackend: "software", backendFingerprint: "x" })).toThrow();
  });

  it("exposes exactly the two frozen GL backend classes", () => {
    expect([...GL_BACKENDS]).toEqual(["hardware", "software"]);
    expect(isGlBackend("hardware")).toBe(true);
    expect(isGlBackend("software")).toBe(true);
    expect(isGlBackend("gpu")).toBe(false);
    expect(BACKEND_FINGERPRINT_PATTERN.test(HARDWARE.backendFingerprint)).toBe(true);
  });
});
