// FP34-tts-provider (phase A) — `synthesizeNarration` tests (node §6 / §10).
//
// Real SQLite store, real FP28 CAS ingest, real FP31 cost governance and a
// deterministic FAKE engine runner (the phase-A seam). Covers: the WAV enters CAS
// through the one writer with hash == received bytes; provenance is complete;
// timing is `none` and never fabricated; the FP31 zero-cost `LOCAL_COMPUTE` event
// is recorded; a repeated request is REUSED (one asset, one cost event, one run);
// every request-validation negative fails closed; a PINS mismatch fails closed;
// and no outbound request is made.
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AUDIO_DOCUMENT_SCHEMA_VERSION,
  assertAudioDocument,
  computeContentHash,
  openProjectStore,
  readAsset,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createCostGovernanceApi } from "../cost/index.js";
import { createFakeTtsRunner, narrationFixtureWav } from "./fake-runner.js";
import { TtsError } from "./errors.js";
import { synthesizeNarration } from "./synthesize.js";
import type { SynthesizeNarrationOptions } from "./contract.js";
import type { TtsVoiceEntry } from "./voice-registry.js";

const PROJECT = "proj-fp34";
const SESSION = "session-fp34";
const AT = "2026-10-17T00:00:00.000Z";

let tempDir: string;
let casRoot: string;
let workspace: string;
let connection: ProjectStoreConnection;
let pins: { pinsFile: string; roots: Record<string, string> };
let cost: ReturnType<typeof createCostGovernanceApi>;

function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The stand-in checkpoint bytes the fixtures pin; the fixture voice hashes to them. */
const FIXTURE_CHECKPOINT = new TextEncoder().encode("phase-a pinned checkpoint bytes");

/**
 * FP30-FIX-02 §6 item 5(b): a fixture voice whose `weightsSha256` equals the
 * fixture checkpoint's real hash, so the success paths exercise the tie while the
 * mismatch negative (below) still fails closed.
 */
function fixtureVoiceOverride(): TtsVoiceEntry {
  return {
    voiceId: "melo-zh-default",
    producerKind: "local",
    engineId: "melo-tts",
    engineName: "MeloTTS",
    speakerId: "ZH",
    languages: ["zh"],
    weightsSha256: sha256Hex(FIXTURE_CHECKPOINT),
    licenseId: "MIT",
    attribution: "MeloTTS (MyShell.ai), MIT License, Mandarin built-in speaker ZH",
    engineSourceCommit: null,
    emitsWordTiming: false,
  };
}

function pinFixture(): { pinsFile: string; roots: Record<string, string> } {
  const root = join(tempDir, "melo");
  mkdirSync(root, { recursive: true });
  // A stand-in "checkpoint" whose sha256 the PINS file records.
  const checkpoint = FIXTURE_CHECKPOINT;
  writeFileSync(join(root, "checkpoint.pth"), checkpoint);
  const pinsFile = join(tempDir, "PINS.json");
  writeFileSync(
    pinsFile,
    JSON.stringify({
      files: {
        "melo/checkpoint.pth": { sha256: sha256Hex(checkpoint), bytes: checkpoint.byteLength },
      },
      melotts_source_commit: "1".repeat(40),
    }),
  );
  return { pinsFile, roots: { melo: root } };
}

type BaseOptions = SynthesizeNarrationOptions & { readonly voiceEntryOverride?: TtsVoiceEntry };

function baseOptions(overrides: BaseOptions = {}): BaseOptions {
  return {
    runner: createFakeTtsRunner(),
    pins,
    cost,
    context: { projectId: PROJECT, sessionId: SESSION },
    workspace,
    now: () => Date.parse(AT),
    createdAt: AT,
    voiceEntryOverride: fixtureVoiceOverride(),
    ...overrides,
  };
}

function costEventCount(hash: string): number {
  const row = connection.db
    .prepare("SELECT COUNT(*) AS n FROM cost_event WHERE logical_paid_operation_id = ?")
    .get(`local-tts:${hash}`) as unknown as { n: number };
  return row.n;
}

async function codeOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof TtsError) return error.code;
    throw error;
  }
  throw new Error("expected a TtsError");
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp34-"));
  casRoot = join(tempDir, "cas");
  workspace = join(tempDir, "workspace");
  mkdirSync(workspace, { recursive: true });
  connection = openProjectStore(join(tempDir, "main.sqlite"));
  runMigrations(connection);
  connection.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(PROJECT, "0.1", "{}", 42);
  pins = pinFixture();
  cost = createCostGovernanceApi({ connection, now: () => AT });
});

afterEach(() => {
  try {
    connection.close();
  } catch {
    // already closed
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("synthesizeNarration (phase A)", () => {
  it("ingests the WAV with hash == received bytes, records complete provenance and a zero-cost event", async () => {
    const result = await synthesizeNarration(
      connection,
      casRoot,
      {
        text: "我们用 Python 写了 3 个函数，运行时间是 12.5 毫秒，准确率达到 98%。",
        voiceId: "melo-zh-default",
        language: "zh",
      },
      baseOptions(),
    );

    // Hash equals the received bytes: the asset ref is the sha256 of the fixture WAV.
    const fixtureHash = computeContentHash(narrationFixtureWav());
    expect(result.audioAssetRef).toBe(fixtureHash);
    expect(result.audioAssetHash).toBe(fixtureHash);
    expect(result.created).toBe(true);
    expect(result.speed).toBe(0.85);
    expect(result.normalizedText).toBe(
      "我们用 Python 写了 三 个函数，运行时间是 十二点五 毫秒，准确率达到 百分之九十八。",
    );
    expect(result.unnormalizedFragments).toEqual([]);

    // Timing is honestly absent, never fabricated.
    expect(result.timingAssetRef).toBeNull();
    expect(result.timingNoneReason).toContain("no per-word timing");
    expect(result.provenance.timing.kind).toBe("none");

    // Provenance is complete.
    expect(result.provenance.engine.id).toBe("melo-tts");
    expect(result.provenance.engine.sourceCommit).toBe("1".repeat(40));
    expect(result.provenance.models).toEqual([
      {
        id: "melo/checkpoint.pth",
        sha256: sha256Hex(new TextEncoder().encode("phase-a pinned checkpoint bytes")),
      },
    ]);
    expect(result.provenance.normalizedTextHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(result.provenance.license.id).toBe("MIT");
    expect(result.provenance.license.attribution.length).toBeGreaterThan(0);
    expect(result.provenance.isolationProfile).toBeNull();
    expect(result.provenance.producerRunId).toHaveLength(32);

    // The asset row carries the provenance and the licence.
    const asset = readAsset(connection, PROJECT, result.audioAssetRef);
    expect(asset?.kind).toBe("audio");
    expect(asset?.mediaType).toBe("audio/wav");
    expect(asset?.license).toBe("MIT");
    expect(asset?.sizeBytes).toBe(narrationFixtureWav().byteLength);

    // FP23: the returned ref is usable as an AudioClip sourceRef on a narration track.
    const document = {
      schemaVersion: AUDIO_DOCUMENT_SCHEMA_VERSION,
      tracks: [
        {
          id: "narration",
          kind: "narration" as const,
          clips: [
            { sourceRef: result.audioAssetRef, startFrame: 0, durationInFrames: 800, gain: 1 },
          ],
        },
      ],
    };
    expect(() => assertAudioDocument(document)).not.toThrow();

    // The FP31 genuine zero-cost LOCAL_COMPUTE event is recorded.
    expect(costEventCount(result.canonicalRequestHash)).toBe(1);
    const event = connection.db
      .prepare(
        "SELECT unit, quantity, amount_micros, currency, provider FROM cost_event WHERE logical_paid_operation_id = ?",
      )
      .get(`local-tts:${result.canonicalRequestHash}`) as unknown as {
      unit: string;
      quantity: number;
      amount_micros: number;
      currency: string;
      provider: string;
    };
    expect(event.unit).toBe("LOCAL_COMPUTE");
    expect(event.quantity).toBe(1);
    expect(event.amount_micros).toBe(0);
    expect(event.currency).toBe("USD");
    expect(event.provider).toBe("melo-tts");
  });

  it("reuses an existing narration for the same request: one asset, one run, one cost event", async () => {
    const counter = { calls: 0 };
    const options = baseOptions({ runner: createFakeTtsRunner({ counter }) });
    const request = {
      text: "会议 12:30 开始",
      voiceId: "melo-zh-default",
      language: "zh",
    } as const;

    const first = await synthesizeNarration(connection, casRoot, request, options);
    const second = await synthesizeNarration(connection, casRoot, request, options);

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.audioAssetRef).toBe(first.audioAssetRef);
    expect(counter.calls).toBe(1);
    expect(costEventCount(first.canonicalRequestHash)).toBe(1);
  });

  it("defaults speed to 0.85 and rejects out-of-range and non-numeric speeds", async () => {
    const withDefault = await synthesizeNarration(
      connection,
      casRoot,
      { text: "你好", voiceId: "melo-zh-default", language: "zh" },
      baseOptions(),
    );
    expect(withDefault.speed).toBe(0.85);

    for (const speed of [0.5, 1.3, Number.NaN]) {
      expect(
        await codeOf(() =>
          synthesizeNarration(
            connection,
            casRoot,
            { text: "你好", voiceId: "melo-zh-default", language: "zh", speed },
            baseOptions(),
          ),
        ),
      ).toBe("TTS_SPEED_OUT_OF_RANGE");
    }
    // The boundary values are admitted.
    const low = await synthesizeNarration(
      connection,
      casRoot,
      { text: "低", voiceId: "melo-zh-default", language: "zh", speed: 0.7 },
      baseOptions(),
    );
    expect(low.speed).toBe(0.7);
  });

  it("rejects an empty text, an over-cap text, a control character and a path/script pattern", async () => {
    const request = (text: string) => ({ text, voiceId: "melo-zh-default", language: "zh" });
    expect(
      await codeOf(() => synthesizeNarration(connection, casRoot, request(""), baseOptions())),
    ).toBe("TTS_TEXT_EMPTY");
    expect(
      await codeOf(() =>
        synthesizeNarration(connection, casRoot, request("字".repeat(2001)), baseOptions()),
      ),
    ).toBe("TTS_TEXT_TOO_LONG");
    expect(
      await codeOf(() =>
        synthesizeNarration(connection, casRoot, request("a\u0007b"), baseOptions()),
      ),
    ).toBe("TTS_TEXT_CONTROL_CHARACTER");
    expect(
      await codeOf(() =>
        synthesizeNarration(connection, casRoot, request("C:\\secret\\x.wav"), baseOptions()),
      ),
    ).toBe("TTS_TEXT_SUSPECT_PATTERN");
  });

  it("rejects an unregistered voice and an unsupported language", async () => {
    expect(
      await codeOf(() =>
        synthesizeNarration(
          connection,
          casRoot,
          { text: "你好", voiceId: "nope", language: "zh" },
          baseOptions(),
        ),
      ),
    ).toBe("TTS_VOICE_NOT_REGISTERED");
    expect(
      await codeOf(() =>
        synthesizeNarration(
          connection,
          casRoot,
          { text: "hello", voiceId: "melo-zh-default", language: "en" },
          baseOptions(),
        ),
      ),
    ).toBe("TTS_LANGUAGE_UNSUPPORTED");
  });

  it("fails closed on a PINS hash mismatch and records no cost event", async () => {
    const mismatched = pinFixture();
    writeFileSync(
      mismatched.pinsFile,
      JSON.stringify({ files: { "melo/checkpoint.pth": { sha256: "f".repeat(64) } } }),
    );
    const counter = { calls: 0 };
    const code = await codeOf(() =>
      synthesizeNarration(
        connection,
        casRoot,
        { text: "你好", voiceId: "melo-zh-default", language: "zh" },
        baseOptions({ pins: mismatched, runner: createFakeTtsRunner({ counter }) }),
      ),
    );
    expect(code).toBe("TTS_ENGINE_PIN_MISMATCH");
    expect(counter.calls).toBe(0);
    const row = connection.db.prepare("SELECT COUNT(*) AS n FROM cost_event").get() as unknown as {
      n: number;
    };
    expect(row.n).toBe(0);
  });

  it("fails closed when the seam, pins, cost, context or workspace is missing", async () => {
    const request = { text: "你好", voiceId: "melo-zh-default", language: "zh" } as const;
    {
      const { runner, ...rest } = baseOptions();
      void runner;
      expect(await codeOf(() => synthesizeNarration(connection, casRoot, request, rest))).toBe(
        "TTS_RUNNER_UNAVAILABLE",
      );
    }
    {
      const { pins: _pins, ...rest } = baseOptions();
      void _pins;
      expect(await codeOf(() => synthesizeNarration(connection, casRoot, request, rest))).toBe(
        "TTS_ENGINE_PINS_UNAVAILABLE",
      );
    }
    {
      const { cost: _cost, ...rest } = baseOptions();
      void _cost;
      expect(await codeOf(() => synthesizeNarration(connection, casRoot, request, rest))).toBe(
        "TTS_COST_UNAVAILABLE",
      );
    }
    {
      const { context: _context, ...rest } = baseOptions();
      void _context;
      expect(await codeOf(() => synthesizeNarration(connection, casRoot, request, rest))).toBe(
        "TTS_INVALID_REQUEST",
      );
    }
    {
      const { workspace: _workspace, ...rest } = baseOptions();
      void _workspace;
      expect(await codeOf(() => synthesizeNarration(connection, casRoot, request, rest))).toBe(
        "TTS_WORKSPACE_REQUIRED",
      );
    }
  });

  it("fails closed on a runner failure and on a missing output", async () => {
    const request = { text: "你好", voiceId: "melo-zh-default", language: "zh" } as const;
    expect(
      await codeOf(() =>
        synthesizeNarration(
          connection,
          casRoot,
          request,
          baseOptions({ runner: createFakeTtsRunner({ fail: true }) }),
        ),
      ),
    ).toBe("TTS_RUNNER_FAILED");
    expect(
      await codeOf(() =>
        synthesizeNarration(
          connection,
          casRoot,
          request,
          baseOptions({ runner: createFakeTtsRunner({ writeOutput: false }) }),
        ),
      ),
    ).toBe("TTS_OUTPUT_MISSING");
  });

  it("makes no outbound request and reads no credential (runtime + source guard)", async () => {
    const realFetch = globalThis.fetch;
    let fetchCalls = 0;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (globalThis as any).fetch = () => {
      fetchCalls += 1;
      throw new Error("network disabled by the test");
    };
    try {
      await synthesizeNarration(
        connection,
        casRoot,
        { text: "你好", voiceId: "melo-zh-default", language: "zh" },
        baseOptions(),
      );
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(fetchCalls).toBe(0);

    // The module sources import no network client and read no environment variable.
    const here = dirname(fileURLToPath(import.meta.url));
    const sources = readdirSync(here).filter(
      (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
    );
    const forbidden = [
      /node:https?/,
      /node:net\b/,
      /node:dns\b/,
      /node:tls\b/,
      /\bprocess\.env\b/,
      /\bfetch\(/,
    ];
    for (const name of sources) {
      const text = readFileSync(join(here, name), "utf8");
      for (const pattern of forbidden) {
        expect(pattern.test(text), `${name} must not match ${String(pattern)}`).toBe(false);
      }
    }
  });
});
