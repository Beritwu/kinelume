// FP12-measurement-producers — evaluation fail-closed tests.
//
// Node §10/§11: a producer failure never converts to a pass. With the kinocut
// transport unreachable the evaluation record has no verifier runs and every
// check that a producer would have supplied is `unavailable` (structured),
// never clean.
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { KinocutTransport } from "@motion/export-ffmpeg";
import type { DeliveryExpectedSpec } from "@motion/verifier";

import { evaluateArtifact, produceArtifactFacts } from "./index.js";

function failingTransport(): KinocutTransport {
  return {
    describe: () => ({ kind: "in-memory", command: "kino-unreachable" }),
    invoke: async () => {
      throw new Error("invoke is not used by the producer");
    },
    probe: async () => {
      throw new Error("kinocut could not be started");
    },
    extractFrame: async () => {
      throw new Error("extractFrame is not used by the producer");
    },
    mixAudio: async () => {
      throw new Error("mixAudio is not used by the producer");
    },
    audioQuality: async () => {
      throw new Error("audioQuality is not used by the producer");
    },
    audioWaveform: async () => {
      throw new Error("audioWaveform is not used by the producer");
    },
  };
}

const EXPECTED_SPEC: DeliveryExpectedSpec = {
  width: 320,
  height: 240,
  frameRate: { numerator: 25, denominator: 1 },
  frameCount: 8,
  video: { codec: "h264" },
  audio: { required: false },
  durationSeconds: 0.32,
};

describe("FP12 evaluation fail-closed", () => {
  it("produceArtifactFacts fails closed with a structured code when kinocut is unreachable", async () => {
    await expect(
      produceArtifactFacts(
        {
          artifactPath: join(tmpdir(), "does-not-exist.mp4"),
          allowedRoots: [tmpdir()],
          frameRate: { numerator: 25, denominator: 1 },
          expectedSpec: EXPECTED_SPEC,
          workDirectory: join(tmpdir(), "fp12-work"),
        },
        { transport: failingTransport() },
      ),
    ).rejects.toMatchObject({ name: "MeasurementProducerError", code: "CONTAINER_PROBE_FAILED" });
  });

  it("evaluateArtifact records the affected checks unavailable and runs no verifier gate", async () => {
    const evaluation = await evaluateArtifact(
      {
        artifactPath: join(tmpdir(), "does-not-exist.mp4"),
        allowedRoots: [tmpdir()],
        frameRate: { numerator: 25, denominator: 1 },
        expectedSpec: EXPECTED_SPEC,
        workDirectory: join(tmpdir(), "fp12-work"),
      },
      { transport: failingTransport() },
    );

    expect(evaluation.facts).toBeNull();
    expect(evaluation.delivery).toBeNull();
    expect(evaluation.motionSafety).toBeNull();
    expect(evaluation.motion).toBeNull();
    expect(evaluation.perceptual).toBeNull();
    expect(evaluation.gating).toBeNull();
    expect(evaluation.unavailableReason).toContain("CONTAINER_PROBE_FAILED");

    const byId = new Map(evaluation.coverage.map((entry) => [entry.checkId, entry]));
    expect(byId.get("D1")?.status).toBe("unavailable");
    expect(byId.get("D10")?.status).toBe("unavailable");
    expect(byId.get("M8")?.status).toBe("unavailable");
    expect(byId.get("M9")?.status).toBe("unavailable");
    expect(byId.get("P5")?.status).toBe("unavailable");
    // No check is reported as produced/passed when nothing was measured.
    expect(evaluation.coverage.some((entry) => entry.status === "produced")).toBe(false);
    // A check with no applicable producer is still n/a, not unavailable.
    expect(byId.get("P10")?.status).toBe("n/a");
  });
});
