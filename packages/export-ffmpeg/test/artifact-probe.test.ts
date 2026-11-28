// FP05-kinocut-artifact-probe §10 (unit / NON-PROOF).
//
// Everything here injects a fake `KinocutTransport`; it exercises the factory's
// gate, argv and mapping logic only. It is NOT production proof: no real kinocut
// runs, so it can never establish that `kino info --exact` really returns these
// fields. The real-kinocut + real-media proof lives in
// `artifact-probe.integration.test.ts` (gated by KINOCUT_E2E=1). These cases are
// labelled NON-PROOF per ACR-FACTORY-FP05-001 §6.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  buildInfoArgv,
  createKinocutArtifactProbe,
  parseRationalFrameRate,
  type KinocutArtifactProbeOptions,
  type KinocutProbeInvocation,
  type KinocutRawResult,
  type KinocutTransport,
} from "../src/index.js";
import { PINNED_KINOCUT_VERSION } from "../src/contracts.js";
import { ExportError } from "../src/errors.js";
import { sha256OfBuffer } from "../src/hash.js";

let workDir: string;
let artifactPath: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "fp05-probe-unit-"));
  artifactPath = join(workDir, "delivery.mp4");
  writeFileSync(artifactPath, Buffer.from("PROBE-UNIT-BYTES"));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function infoStdout(data: Record<string, unknown>): string {
  return JSON.stringify({ success: true, data });
}

function validData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    duration: 2.0,
    width: 1280,
    height: 720,
    codec: "h264",
    audio_codec: "aac",
    audio_sample_rate: 48000,
    format: "mov,mp4,m4a,3gp,3g2,mj2",
    frame_count: 47,
    frame_count_source: "decoded",
    r_frame_rate: "24000/1001",
    avg_frame_rate: "24000/1001",
    ...overrides,
  };
}

function rawResult(overrides: Partial<KinocutRawResult> = {}): KinocutRawResult {
  return {
    command: "kino",
    argv: ["--format", "json", "info", artifactPath, "--exact"],
    kinocutVersion: PINNED_KINOCUT_VERSION,
    exitCode: 0,
    stdout: infoStdout(validData()),
    stderr: "",
    timedOut: false,
    stdoutBytes: 0,
    stderrBytes: 0,
    wallClockMs: 1,
    capabilities: { exactProbe: true },
    ...overrides,
  };
}

function transportReturning(
  result: KinocutRawResult,
  capture?: (invocation: KinocutProbeInvocation) => void,
): KinocutTransport {
  return {
    describe: () => ({ kind: "in-memory", command: "kino" }),
    invoke: () => Promise.reject(new Error("invoke is not exercised by the probe")),
    probe: (invocation) => {
      capture?.(invocation);
      return Promise.resolve(result);
    },
    extractFrame: () => Promise.reject(new Error("extract-frame is not exercised by the probe")),
    mixAudio: () => Promise.reject(new Error("mix-audio is not exercised by the probe")),
    audioQuality: () => Promise.reject(new Error("video-quality-check is not exercised by the probe")),
    audioWaveform: () => Promise.reject(new Error("audio-waveform is not exercised by the probe")),
  };
}

function transportRejecting(error: unknown): KinocutTransport {
  return {
    describe: () => ({ kind: "in-memory", command: "kino" }),
    invoke: () => Promise.reject(new Error("invoke is not exercised by the probe")),
    probe: () => Promise.reject(error),
    extractFrame: () => Promise.reject(new Error("extract-frame is not exercised by the probe")),
    mixAudio: () => Promise.reject(new Error("mix-audio is not exercised by the probe")),
    audioQuality: () => Promise.reject(new Error("video-quality-check is not exercised by the probe")),
    audioWaveform: () => Promise.reject(new Error("audio-waveform is not exercised by the probe")),
  };
}

function makeProbe(
  transport: KinocutTransport,
  overrides: Partial<KinocutArtifactProbeOptions> = {},
) {
  return createKinocutArtifactProbe(transport, {
    resolveArtifactPath: () => artifactPath,
    allowedRoots: [workDir],
    ...overrides,
  });
}

const REQUEST = {
  targetRef: `artifact:${sha256OfBuffer(Buffer.from("PROBE-UNIT-BYTES"))}`,
  projectId: "p",
  shotId: null,
  expectedSpec: {
    width: 1280,
    height: 720,
    frameRate: { numerator: 24000, denominator: 1001 },
    frameCount: 47,
    video: { codec: "h264" },
    audio: { required: true },
    durationSeconds: 2,
  },
} as const;

describe("parseRationalFrameRate", () => {
  it("parses a raw ffprobe fraction without rounding", () => {
    expect(parseRationalFrameRate("24000/1001")).toEqual({ numerator: 24000, denominator: 1001 });
    expect(parseRationalFrameRate("30/1")).toEqual({ numerator: 30, denominator: 1 });
  });

  it("returns null for anything unmeasurable", () => {
    for (const value of [null, undefined, "", "abc", "24000", "24.5", "1/0", "0/1", "-1/2", 24]) {
      expect(parseRationalFrameRate(value)).toBeNull();
    }
  });
});

describe("buildInfoArgv", () => {
  it("adds --exact only when asked, leaving the default argv unchanged", () => {
    expect(buildInfoArgv("/x.mp4")).toEqual(["--format", "json", "info", "/x.mp4"]);
    expect(buildInfoArgv("/x.mp4", false)).toEqual(["--format", "json", "info", "/x.mp4"]);
    expect(buildInfoArgv("/x.mp4", true)).toEqual([
      "--format",
      "json",
      "info",
      "/x.mp4",
      "--exact",
    ]);
  });
});

describe("NON-PROOF createKinocutArtifactProbe (fake transport)", () => {
  it("runs the exact probe and maps a decoded count + rational rate losslessly", async () => {
    let captured: KinocutProbeInvocation | undefined;
    const probe = makeProbe(
      transportReturning(rawResult(), (invocation) => {
        captured = invocation;
      }),
    );

    const result = await probe(REQUEST);

    expect(captured?.exact).toBe(true);
    expect(captured?.inputPath).toBe(artifactPath);
    expect(result.facts.frameCount).toBe(47);
    expect(result.facts.frameRate).toEqual({ numerator: 24000, denominator: 1001 });
    expect(result.facts.width).toBe(1280);
    expect(result.facts.height).toBe(720);
    expect(result.facts.video.codec).toBe("h264");
    expect(result.facts.durationSeconds).toBe(2);
    expect(result.facts.audioTracks).toEqual([{ codec: "aac", sampleRate: 48000 }]);    expect(result.facts.loudnessLufs).toBeNull();
    expect(result.renderedArtifactRef.casRef).toBe(sha256OfBuffer(Buffer.from("PROBE-UNIT-BYTES")));
    expect(result.renderedArtifactRef.note).toContain(`kinocut=${PINNED_KINOCUT_VERSION}`);
    expect(result.renderedArtifactRef.note).toContain("container=mov,mp4");
  });

  it("reports frameRate: null when r_frame_rate is missing/unparseable", async () => {
    const probe = makeProbe(
      transportReturning(rawResult({ stdout: infoStdout(validData({ r_frame_rate: null })) })),
    );
    const result = await probe(REQUEST);
    expect(result.facts.frameRate).toBeNull();
  });

  it("fails closed when frame_count_source is not 'decoded' (never duration x fps)", async () => {
    const probe = makeProbe(
      transportReturning(
        rawResult({ stdout: infoStdout(validData({ frame_count_source: "estimated" })) }),
      ),
    );
    await expect(probe(REQUEST)).rejects.toMatchObject({ code: "PROBE_FRAME_COUNT_UNMEASURED" });
  });

  it("fails closed when frame_count is missing even if the source says decoded", async () => {
    const probe = makeProbe(
      transportReturning(rawResult({ stdout: infoStdout(validData({ frame_count: null })) })),
    );
    await expect(probe(REQUEST)).rejects.toMatchObject({ code: "PROBE_FRAME_COUNT_UNMEASURED" });
  });

  it("fails closed with no facts on the audio-only shape (success envelope without video dimensions/codec)", async () => {
    // A success envelope that carries container/audio facts but no video stream
    // is the audio-only shape. The probe must not return fabricated video facts:
    // requireFiniteNonNegative(width/height) / requireVideoCodec throw PROBE_FAILED
    // before any result, even though the request's expectedSpec names a video
    // (facts never come from expectedSpec).
    const probe = makeProbe(
      transportReturning(
        rawResult({
          stdout: infoStdout(
            validData({ width: undefined, height: undefined, codec: undefined }),
          ),
        }),
      ),
    );
    const outcome = await probe(REQUEST).then(
      () => "resolved" as const,
      (error: unknown) => error,
    );
    expect(outcome).toMatchObject({ code: "PROBE_FAILED" });
    expect(outcome).not.toBe("resolved");
  });

  it("fails closed when the observed version is null", async () => {
    const probe = makeProbe(transportReturning(rawResult({ kinocutVersion: null })));
    await expect(probe(REQUEST)).rejects.toMatchObject({ code: "KINOCUT_BUILD_UNSUPPORTED" });
  });

  it("fails closed when the observed version differs from the pin", async () => {
    const probe = makeProbe(transportReturning(rawResult({ kinocutVersion: "1.16.0" })));
    await expect(probe(REQUEST)).rejects.toMatchObject({ code: "KINOCUT_BUILD_UNSUPPORTED" });
  });

  it("fails closed when the exact-probe capability is absent", async () => {
    const withoutCapabilities: KinocutRawResult = { ...rawResult() };
    delete (withoutCapabilities as { capabilities?: unknown }).capabilities;
    const probe = makeProbe(transportReturning(withoutCapabilities));
    await expect(probe(REQUEST)).rejects.toMatchObject({ code: "KINOCUT_BUILD_UNSUPPORTED" });
  });

  it("fails closed when the exact-probe capability is false", async () => {
    const probe = makeProbe(transportReturning(rawResult({ capabilities: { exactProbe: false } })));
    await expect(probe(REQUEST)).rejects.toMatchObject({ code: "KINOCUT_BUILD_UNSUPPORTED" });
  });

  it("maps a missing/unstartable kinocut to a structured unavailable error", async () => {
    const probe = makeProbe(transportRejecting(new ExportError("KINOCUT_FAILED", "ENOENT")));
    await expect(probe(REQUEST)).rejects.toMatchObject({ code: "PROBE_UNAVAILABLE" });
  });

  it("surfaces a transport timeout as a structured failure with no facts", async () => {
    const probe = makeProbe(transportReturning(rawResult({ timedOut: true, exitCode: -1 })));
    await expect(probe(REQUEST)).rejects.toMatchObject({ code: "KINOCUT_TIMEOUT" });
  });

  it("surfaces a transport byte-limit as a structured failure", async () => {
    const probe = makeProbe(transportRejecting(new ExportError("KINOCUT_OUTPUT_LIMIT", "too big")));
    await expect(probe(REQUEST)).rejects.toMatchObject({ code: "KINOCUT_OUTPUT_LIMIT" });
  });

  it("fails closed on a non-zero exit (corrupt/truncated input)", async () => {
    const probe = makeProbe(
      transportReturning(
        rawResult({
          exitCode: 1,
          stdout: JSON.stringify({ success: false, error: { code: "invalid_input" } }),
        }),
      ),
    );
    await expect(probe(REQUEST)).rejects.toMatchObject({ code: "PROBE_FAILED" });
  });

  it("fails closed on malformed JSON", async () => {
    const probe = makeProbe(transportReturning(rawResult({ stdout: "not json at all" })));
    await expect(probe(REQUEST)).rejects.toMatchObject({ code: "PROBE_FAILED" });
  });

  it("rejects a resolved path outside the allowed roots (I-3)", async () => {
    const outside = mkdtempSync(join(tmpdir(), "fp05-probe-outside-"));
    try {
      const outsideFile = join(outside, "delivery.mp4");
      writeFileSync(outsideFile, Buffer.from("x"));
      const probe = makeProbe(transportReturning(rawResult()), {
        resolveArtifactPath: () => outsideFile,
      });
      await expect(probe(REQUEST)).rejects.toMatchObject({ code: "PATH_REJECTED" });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("rejects a nonexistent artifact path (I-3)", async () => {
    const probe = makeProbe(transportReturning(rawResult()), {
      resolveArtifactPath: () => join(workDir, "missing.mp4"),
    });
    await expect(probe(REQUEST)).rejects.toMatchObject({ code: "PATH_REJECTED" });
  });

  it("FP51: reports the three detector arrays as null ('not measured'), never []", async () => {
    const probe = makeProbe(transportReturning(rawResult()));
    const result = await probe(REQUEST);
    expect(result.facts.silenceSegments).toBeNull();
    expect(result.facts.blackSegments).toBeNull();
    expect(result.facts.maskingWarnings).toBeNull();
  });
});
