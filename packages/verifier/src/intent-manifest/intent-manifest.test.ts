// N06-04-intent-manifest-advisory-gating — intent whitelist gating tests.
//
// Covers node §10 (D12+holds, M1+transitions, no-declaration, M9 promotion with
// and without covering holds, D1 rejection) plus the defensive rules of §6/§8:
// an empty/absent manifest never auto-exempts, a fail-closed check is never
// exempted, and the raw measurement entry is never mutated.

import { describe, expect, it } from "vitest";
import type { CheckGate, CheckLayerTag, CheckRegistryEntry } from "../registry/index.js";
import type { FrameRate, TimeSegment } from "../gates/delivery-container/contract.js";
import {
  evaluateIntentGating,
  validateIntentManifest,
} from "./index.js";
import type { AdvisoryGateCandidate, IntentManifest } from "./index.js";

const CAS_REF = `sha256:${"a".repeat(64)}`;
const FRAME_RATE: FrameRate = Object.freeze({ numerator: 30, denominator: 1 });

function entry(
  id: string,
  gate: CheckGate,
  layerTag: CheckLayerTag,
  confidence: CheckRegistryEntry["confidence"] = "suspect",
): CheckRegistryEntry {
  return Object.freeze({
    id,
    "layer-tag": layerTag,
    measurement: "program",
    gate,
    confidence,
    "evidence-ref": Object.freeze({ casRef: CAS_REF }),
  });
}

function candidate(
  e: CheckRegistryEntry,
  evidence: { readonly frameRefs?: readonly number[]; readonly segments?: readonly TimeSegment[] } = {},
): AdvisoryGateCandidate {
  return { entry: e, ...evidence };
}

function manifest(partial: Partial<IntentManifest>): IntentManifest {
  return {
    holds: [],
    transitions: [],
    handoffs: [],
    stylistic: [],
    ...partial,
  };
}

describe("N06-04 intent-manifest advisory gating", () => {
  it("§10: D12 advisory result inside a declared hold is annotated exempted, entry untouched", () => {
    const d12Entry = entry("D12", "advisory", "delivery-container", "check");
    const segments: readonly TimeSegment[] = [{ startSeconds: 1.2, endSeconds: 1.8 }];
    const result = evaluateIntentGating({
      manifest: manifest({ holds: [{ startFrame: 30, endFrame: 60, reason: "deliberate pause" }] }),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(d12Entry, { segments })],
    });

    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.decisions).toHaveLength(1);
    const decision = result.decisions[0]!;
    expect(decision.checkId).toBe("D12");
    expect(decision.whitelistHit).toBe(true);
    expect(decision.effectiveGate).toBe("exempted");
    expect(decision.matchedIntents).toContain("holds[0]");
    // Raw evidence preserved: same object, same confidence.
    expect(decision.originalEntry).toBe(d12Entry);
    expect(decision.originalEntry.confidence).toBe("check");
    expect(decision.originalEntry.gate).toBe("advisory");
  });

  it("§10: M1 advisory result inside a declared transition is annotated exempted", () => {
    const m1Entry = entry("M1", "advisory", "motion");
    const result = evaluateIntentGating({
      manifest: manifest({
        transitions: [{ startFrame: 10, endFrame: 12, kind: "hard-cut" }],
      }),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(m1Entry, { frameRefs: [11, 11] })],
    });

    const decision = result.decisions[0]!;
    expect(decision.whitelistHit).toBe(true);
    expect(decision.effectiveGate).toBe("exempted");
    expect(decision.matchedIntents).toContain("transitions[0]");
    expect(decision.originalEntry.confidence).toBe("suspect");
  });

  it("§10: no declaration means no auto-exemption; measurement presented as-is", () => {
    const m1Entry = entry("M1", "advisory", "motion");
    const result = evaluateIntentGating({
      manifest: null,
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(m1Entry, { frameRefs: [11] })],
    });

    const decision = result.decisions[0]!;
    expect(decision.whitelistHit).toBe(false);
    expect(decision.effectiveGate).toBe("advisory");
    expect(decision.matchedIntents).toHaveLength(0);
    expect(decision.originalEntry).toBe(m1Entry);
  });

  it("§10: explicit anti-PPT flag without a covering hold promotes M9 to fail-closed", () => {
    const m9Entry = entry("M9", "advisory", "motion", "check");
    const result = evaluateIntentGating({
      manifest: null,
      frameRate: FRAME_RATE,
      antiPptGate: true,
      advisoryResults: [candidate(m9Entry, { frameRefs: [120] })],
    });

    const decision = result.decisions[0]!;
    expect(decision.whitelistHit).toBe(false);
    expect(decision.effectiveGate).toBe("fail-closed");
    // The promotion is annotation-only: the entry itself is not rewritten.
    expect(decision.originalEntry.gate).toBe("advisory");
  });

  it("§10: a covering hold wins over the anti-PPT flag (declaration over request)", () => {
    const m9Entry = entry("M9", "advisory", "motion", "check");
    const result = evaluateIntentGating({
      manifest: manifest({ holds: [{ startFrame: 100, endFrame: 130 }] }),
      frameRate: FRAME_RATE,
      antiPptGate: true,
      advisoryResults: [candidate(m9Entry, { frameRefs: [120] })],
    });

    const decision = result.decisions[0]!;
    expect(decision.whitelistHit).toBe(true);
    expect(decision.effectiveGate).toBe("exempted");
    expect(decision.effectiveGate).not.toBe("fail-closed");
  });

  it("§10/§11.4: an exemption declaration naming D1 is rejected with a fail-closed error", () => {
    const result = evaluateIntentGating({
      manifest: manifest({ exemptChecks: ["D1"] }),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(entry("D12", "advisory", "delivery-container"))],
    });

    expect(result.valid).toBe(false);
    expect(result.decisions).toHaveLength(0);
    expect(result.errors[0]!.code).toBe("fail-closed-not-exemptible");
    expect(result.errors[0]!.path).toBe("manifest.exemptChecks[0]");
    expect(result.errors[0]!.message).toContain("fail-closed");
  });

  it("M9 stays advisory when the anti-PPT flag is absent even without any hold", () => {
    const m9Entry = entry("M9", "advisory", "motion", "check");
    const result = evaluateIntentGating({
      manifest: manifest({ holds: [{ startFrame: 0, endFrame: 10 }] }),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(m9Entry, { frameRefs: [120] })],
    });

    const decision = result.decisions[0]!;
    expect(decision.whitelistHit).toBe(false);
    expect(decision.effectiveGate).toBe("advisory");
  });

  it("does not promote an M9 verdict that has no measured static evidence", () => {
    const m9Entry = entry("M9", "advisory", "motion", "n/a");
    const result = evaluateIntentGating({
      manifest: null,
      frameRate: FRAME_RATE,
      antiPptGate: true,
      advisoryResults: [candidate(m9Entry)],
    });

    expect(result.decisions[0]!.effectiveGate).toBe("advisory");
  });

  it("a recognized stylistic tag globally exempts its mapped checks", () => {
    const m2Entry = entry("M2", "advisory", "motion");
    const result = evaluateIntentGating({
      manifest: manifest({ stylistic: ["stop-motion"] }),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(m2Entry, { frameRefs: [7] })],
    });

    const decision = result.decisions[0]!;
    expect(decision.whitelistHit).toBe(true);
    expect(decision.matchedIntents).toContain("stylistic:stop-motion");
  });

  it("an unrecognized stylistic tag exempts nothing (no auto-exemption)", () => {
    const m2Entry = entry("M2", "advisory", "motion");
    const result = evaluateIntentGating({
      manifest: manifest({ stylistic: ["totally-new-style"] }),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(m2Entry, { frameRefs: [7] })],
    });

    expect(result.decisions[0]!.whitelistHit).toBe(false);
    expect(result.decisions[0]!.effectiveGate).toBe("advisory");
  });

  it("a declared hand-off exempts M6 near that frame", () => {
    const m6Entry = entry("M6", "advisory", "motion");
    const result = evaluateIntentGating({
      manifest: manifest({ handoffs: [{ frame: 50, fromShot: "s1", toShot: "s2" }] }),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(m6Entry, { frameRefs: [51] })],
    });

    const decision = result.decisions[0]!;
    expect(decision.whitelistHit).toBe(true);
    expect(decision.matchedIntents).toContain("handoffs[0]");
  });

  it("an explicit advisory check id in exemptChecks is honored", () => {
    const m7Entry = entry("M7", "advisory", "motion", "check");
    const result = evaluateIntentGating({
      manifest: manifest({ exemptChecks: ["M7"] }),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(m7Entry, { frameRefs: [3] })],
    });

    expect(result.decisions[0]!.whitelistHit).toBe(true);
    expect(result.decisions[0]!.effectiveGate).toBe("exempted");
    expect(result.decisions[0]!.matchedIntents).toContain("exemptChecks");
  });

  it("a fail-closed entry is never exempted, even when a hold overlaps its evidence", () => {
    // Gate-consistency guard: a fail-closed verdict must never be whitelisted.
    const failClosedM9 = entry("M9", "fail-closed", "motion", "suspect");
    const result = evaluateIntentGating({
      manifest: manifest({ holds: [{ startFrame: 100, endFrame: 140 }] }),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(failClosedM9, { frameRefs: [120] })],
    });

    const decision = result.decisions[0]!;
    expect(decision.whitelistHit).toBe(false);
    expect(decision.effectiveGate).toBe("fail-closed");
  });

  it("an empty manifest object is a valid no-op declaration", () => {
    const validation = validateIntentManifest({});
    expect(validation.valid).toBe(true);
    expect(validation.manifest).not.toBeNull();

    const result = evaluateIntentGating({
      manifest: manifest({}),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(entry("M1", "advisory", "motion"), { frameRefs: [11] })],
    });

    expect(result.valid).toBe(true);
    expect(result.decisions[0]!.whitelistHit).toBe(false);
    expect(result.decisions[0]!.effectiveGate).toBe("advisory");
  });

  it("preserves decision order and original entries across multiple results", () => {
    const first = entry("M1", "advisory", "motion");
    const second = entry("M9", "advisory", "motion", "check");
    const result = evaluateIntentGating({
      manifest: manifest({ holds: [{ startFrame: 100, endFrame: 130 }] }),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(first, { frameRefs: [11] }), candidate(second, { frameRefs: [120] })],
    });

    expect(result.decisions.map((d) => d.checkId)).toEqual(["M1", "M9"]);
    expect(result.decisions[0]!.originalEntry).toBe(first);
    expect(result.decisions[1]!.originalEntry).toBe(second);
    expect(result.decisions[0]!.whitelistHit).toBe(false);
    expect(result.decisions[1]!.whitelistHit).toBe(true);
  });

  it("validateIntentManifest rejects a malformed range", () => {
    const validation = validateIntentManifest({
      holds: [{ startFrame: 90, endFrame: 10 }],
      transitions: [],
      handoffs: [],
      stylistic: [],
    });

    expect(validation.valid).toBe(false);
    expect(validation.manifest).toBeNull();
    expect(validation.errors[0]!.code).toBe("manifest-invalid");
  });

  it("validateIntentManifest flags an unknown exempt check id", () => {
    const validation = validateIntentManifest({ exemptChecks: ["Z9"] });

    expect(validation.valid).toBe(false);
    expect(validation.errors[0]!.code).toBe("unknown-exempt-check");
  });

  it("rejects an exemptChecks declaration naming the M11 photosensitivity red line", () => {
    const result = evaluateIntentGating({
      manifest: manifest({ exemptChecks: ["M11"] }),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(entry("M1", "advisory", "motion"))],
    });

    expect(result.valid).toBe(false);
    expect(result.decisions).toHaveLength(0);
    expect(result.errors[0]!.code).toBe("fail-closed-not-exemptible");
  });

  // FP12-measurement-producers: per-check intentional acceptance (reviewer+reason).
  it("FP12: an acceptedChecks entry annotates the check intentional with reviewer + reason", () => {
    const d12Entry = entry("D12", "advisory", "delivery-container", "check");
    const result = evaluateIntentGating({
      manifest: manifest({
        acceptedChecks: [{ checkId: "D12", reviewer: "director", reason: "lawful black hold" }],
      }),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(d12Entry, { segments: [{ startSeconds: 1, endSeconds: 2 }] })],
    });

    expect(result.valid).toBe(true);
    const decision = result.decisions[0]!;
    expect(decision.whitelistHit).toBe(true);
    expect(decision.intentional).toBe(true);
    expect(decision.effectiveGate).toBe("intentional");
    expect(decision.matchedIntents.join(" ")).toContain("reviewer=director");
    expect(decision.matchedIntents.join(" ")).toContain("lawful black hold");
    // The raw entry is never mutated.
    expect(decision.originalEntry).toBe(d12Entry);
    expect(decision.originalEntry.gate).toBe("advisory");
  });

  it("FP12: without acceptedChecks the same check stays a plain threshold verdict (effectiveGate=advisory)", () => {
    const d12Entry = entry("D12", "advisory", "delivery-container", "check");
    const result = evaluateIntentGating({
      manifest: manifest({}),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(d12Entry, { segments: [{ startSeconds: 1, endSeconds: 2 }] })],
    });

    const decision = result.decisions[0]!;
    expect(decision.whitelistHit).toBe(false);
    expect(decision.intentional).toBe(false);
    expect(decision.effectiveGate).toBe("advisory");
  });

  it("FP12: acceptedChecks naming a fail-closed check is rejected whole (fail-closed-not-exemptible)", () => {
    const result = evaluateIntentGating({
      manifest: manifest({
        acceptedChecks: [{ checkId: "M11", reviewer: "director", reason: "stylistic flash" }],
      }),
      frameRate: FRAME_RATE,
      advisoryResults: [candidate(entry("D12", "advisory", "delivery-container"))],
    });

    expect(result.valid).toBe(false);
    expect(result.decisions).toHaveLength(0);
    expect(result.errors[0]!.code).toBe("fail-closed-not-exemptible");
    expect(result.errors[0]!.path).toBe("manifest.acceptedChecks[0].checkId");
  });

  it("FP12: acceptedChecks requires a non-empty reviewer and reason", () => {
    const missingReviewer = validateIntentManifest({
      acceptedChecks: [{ checkId: "D12", reviewer: "", reason: "ok" }],
    });
    expect(missingReviewer.valid).toBe(false);
    expect(missingReviewer.errors[0]!.path).toBe("manifest.acceptedChecks[0].reviewer");

    const missingReason = validateIntentManifest({
      acceptedChecks: [{ checkId: "D12", reviewer: "director", reason: "" }],
    });
    expect(missingReason.valid).toBe(false);
    expect(missingReason.errors[0]!.path).toBe("manifest.acceptedChecks[0].reason");
  });

  it("FP12: acceptedChecks naming an unknown check id is rejected (unknown-exempt-check)", () => {
    const validation = validateIntentManifest({
      acceptedChecks: [{ checkId: "Z9", reviewer: "director", reason: "ok" }],
    });
    expect(validation.valid).toBe(false);
    expect(validation.errors[0]!.code).toBe("unknown-exempt-check");
  });
});
