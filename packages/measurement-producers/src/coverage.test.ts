// FP12-measurement-producers — coverage / traceability tests (pure).
//
// Covers node §10: "every check in the registry traces to a producer or an
// explicit n/a rationale"; weak checks report n/a, never a spurious pass; and a
// measurement failure degrades the produced checks to `unavailable`, not pass.
import { describe, expect, it } from "vitest";

import {
  REGISTRY_CHECK_IDS,
  assertRegistryCoverageComplete,
  buildCheckCoverage,
  type MeasurementFactSet,
} from "./index.js";

function facts(): MeasurementFactSet {
  return {
    artifact: { casRef: "sha256:x", path: "/tmp/a.mp4", sizeBytes: 10 },
    evidenceRef: { casRef: "sha256:x", note: "container" },
    container: {
      width: 320,
      height: 240,
      frameRate: { numerator: 25, denominator: 1 },
      frameCount: 8,
      durationSeconds: 0.32,
      videoCodec: "h264",
      audioTrackCount: 0,
      sizeBytes: 10,
      contentHash: "sha256:x",
    },
    frames: null,
    readingTime: null,
    audio: {
      audioTrackCount: 0,
      loudnessLufs: null,
      truePeakDbtp: null,
      maxPeakLevelDb: null,
      clipping: false,
      clippingCeilingDbfs: -0.1,
      silenceRanges: [],
      videoDurationSeconds: null,
      audioDurationSeconds: null,
      avSyncMs: null,
      loudnessMode: "none",
    },
  };
}

describe("FP12 registry coverage", () => {
  it("covers every frozen registry check id exactly once", () => {
    assertRegistryCoverageComplete();
    const coverage = buildCheckCoverage(facts(), null);
    expect(coverage.map((entry) => entry.checkId)).toEqual([...REGISTRY_CHECK_IDS]);
    expect(new Set(coverage.map((entry) => entry.checkId)).size).toBe(REGISTRY_CHECK_IDS.length);
  });

  it("a produced row carries a producer and an evidence-ref; a non-produced row carries a reason", () => {
    const coverage = buildCheckCoverage(facts(), null);
    for (const entry of coverage) {
      if (entry.status === "produced") {
        expect(entry.producer, entry.checkId).toBeTruthy();
        expect(entry.evidenceRef, entry.checkId).toBeDefined();
        expect(entry.reason, entry.checkId).toBeUndefined();
      } else {
        expect(entry.reason, entry.checkId).toBeTruthy();
        expect(entry.producer, entry.checkId).toBeUndefined();
      }
    }
  });

  it("a weakly-correlated check reports n/a with a rationale, never a spurious pass", () => {
    const coverage = buildCheckCoverage(facts(), null);
    const byId = new Map(coverage.map((entry) => [entry.checkId, entry]));
    for (const id of ["M1", "M2", "M12", "P1", "P10"]) {
      expect(byId.get(id)?.status, id).toBe("n/a");
      expect(byId.get(id)?.reason, id).toBeTruthy();
    }
  });

  it("FP24 registers the audio checks as produced through the audio producer", () => {
    const coverage = buildCheckCoverage(facts(), null);
    const byId = new Map(coverage.map((entry) => [entry.checkId, entry]));
    for (const id of ["D7", "D10", "D11", "M8"]) {
      expect(byId.get(id)?.status, id).toBe("produced");
      expect(byId.get(id)?.producer, id).toContain("audio-producer");
      expect(byId.get(id)?.evidenceRef, id).toBeDefined();
    }
  });

  it("marks the M11 photosensitivity red line unavailable (never a pass)", () => {
    const coverage = buildCheckCoverage(facts(), null);
    const m11 = coverage.find((entry) => entry.checkId === "M11");
    expect(m11?.status).toBe("unavailable");
    expect(m11?.reason).toContain("photosensitivity");
  });

  it("degrades produced checks to unavailable when the artifact could not be measured", () => {
    const coverage = buildCheckCoverage(null, "PROBE_UNAVAILABLE: kinocut not reachable");
    const byId = new Map(coverage.map((entry) => [entry.checkId, entry]));
    // Previously-produced checks are now unavailable, never produced/passed.
    for (const id of ["D1", "D3", "D6", "D8", "D10", "D12", "M8", "M9", "P5"]) {
      expect(byId.get(id)?.status, id).toBe("unavailable");
      expect(byId.get(id)?.reason, id).toContain("PROBE_UNAVAILABLE");
    }
    // A check with no applicable producer stays n/a regardless.
    expect(byId.get("P10")?.status).toBe("n/a");
    expect(coverage.some((entry) => entry.status === "produced")).toBe(false);
  });
});
