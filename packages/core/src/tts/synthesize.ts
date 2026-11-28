// FP34-tts-provider (phase A) — `synthesizeNarration`, the local narration
// operation (ACR-FACTORY-FP34-001 §6 item 1 kept as approved;
// ACR-FACTORY-FP34-002 §6 items 1/3/4/5/6/7/8).
//
// Flow: validate the request -> normalise the script -> verify the engine pins
// (fail closed) -> look up an existing narration by canonical request hash
// (REUSE, never a global dedupe) -> run the engine through the single seam ->
// ingest the WAV through the ONE FP28 byte writer (hash equals the received
// bytes) -> record the FP31 genuine zero-cost `LOCAL_COMPUTE` event. Word timing
// is `none` unless the engine really produces it, and is NEVER fabricated.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  computeContentHash,
  ingestAsset,
  sha256Prefixed,
  updateAssetDeclaration,
  type ProjectStoreConnection,
} from "@motion/project-store";

import type {
  NarrationResult,
  SynthesizeNarrationOptions,
  SynthesizeNarrationRequest,
  TtsCostRecorder,
  TtsEngineRunner,
  TtsProvenance,
  TtsProvenanceModel,
} from "./contract.js";
import {
  TTS_LANGUAGES,
  TTS_MAX_TEXT_CHARS,
  TTS_SPEED_DEFAULT,
  TTS_SPEED_MAX,
  TTS_SPEED_MIN,
  type TtsContext,
} from "./contract.js";
import { TtsError } from "./errors.js";
import { normalizeNarration } from "./normalize.js";
import {
  DEFAULT_MELO_CHECKPOINT_KEY,
  assertVoiceWeightsPinned,
  verifyEnginePins,
  type TtsEnginePinSet,
  type TtsEnginePinsConfig,
} from "./pins.js";
import { getTtsVoice, type TtsVoiceEntry } from "./voice-registry.js";

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

/**
 * Host-only extension of {@link SynthesizeNarrationOptions} (FP30-FIX-02): a test
 * seam so a unit test can exercise the §6 item 5(b) voice/checkpoint tie with a
 * fixture voice whose `weightsSha256` matches the fixture checkpoint. It is never
 * derived from the request, job params or the model (the request carries only the
 * `voiceId` string); production leaves it undefined and the frozen registry is used.
 */
type SynthesizeNarrationOptionsInternal = SynthesizeNarrationOptions & {
  readonly voiceEntryOverride?: TtsVoiceEntry;
};

/** A control character that never belongs in a narration script (tab/LF/CR allowed). */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
/** Path / script / markup fragments refused before the engine (I-3, I-9). */
const SUSPECT_PATTERN = /(\\|`|\$\{|\{\{|\}\}|https?:\/\/|<\/?script)/;

function tryUnlink(path: string): void {
  try {
    if (existsSync(path)) rmSync(path, { force: true });
  } catch {
    // best-effort cleanup only
  }
}

function isTtsLanguage(value: unknown): boolean {
  return typeof value === "string" && (TTS_LANGUAGES as readonly string[]).includes(value);
}

/** Validates the raw narration text, fail-closed (node §6 item 1). */
export function assertSafeNarrationText(text: unknown): asserts text is string {
  if (typeof text !== "string") {
    throw new TtsError("TTS_INVALID_REQUEST", "text must be a string.");
  }
  if (text.length === 0) {
    throw new TtsError("TTS_TEXT_EMPTY", "the narration text is empty.");
  }
  if ([...text].length > TTS_MAX_TEXT_CHARS) {
    throw new TtsError(
      "TTS_TEXT_TOO_LONG",
      `the narration text is ${[...text].length} characters, over the ${TTS_MAX_TEXT_CHARS} cap.`,
    );
  }
  if (CONTROL_CHARACTER.test(text)) {
    throw new TtsError(
      "TTS_TEXT_CONTROL_CHARACTER",
      "the narration text contains a control character; refusing to synthesise it.",
    );
  }
  if (SUSPECT_PATTERN.test(text)) {
    throw new TtsError(
      "TTS_TEXT_SUSPECT_PATTERN",
      "the narration text contains a path/script/markup fragment; narration is plain script " +
        "text only (I-3, I-9).",
    );
  }
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TtsError("TTS_INVALID_REQUEST", `${field} must be a non-empty string.`);
  }
  return value;
}

function resolveSpeed(request: SynthesizeNarrationRequest): number {
  const speed = request.speed === undefined ? TTS_SPEED_DEFAULT : request.speed;
  if (
    typeof speed !== "number" ||
    !Number.isFinite(speed) ||
    speed < TTS_SPEED_MIN ||
    speed > TTS_SPEED_MAX
  ) {
    throw new TtsError(
      "TTS_SPEED_OUT_OF_RANGE",
      `speed must be a number in [${TTS_SPEED_MIN}, ${TTS_SPEED_MAX}] (default ${TTS_SPEED_DEFAULT}), ` +
        `got ${JSON.stringify(request.speed)}.`,
    );
  }
  return speed;
}

function sortedModels(pinSet: TtsEnginePinSet): readonly TtsProvenanceModel[] {
  return [...pinSet.files]
    .map((file) => ({ id: file.key, sha256: file.sha256 }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function canonicalRequestHash(input: {
  readonly normalizedTextHash: string;
  readonly voiceId: string;
  readonly language: string;
  readonly speed: number;
  readonly engineId: string;
  readonly engineSourceCommit: string | null;
  readonly models: readonly TtsProvenanceModel[];
}): string {
  return sha256Prefixed(
    JSON.stringify({
      version: 1,
      normalizedTextHash: input.normalizedTextHash,
      voiceId: input.voiceId,
      language: input.language,
      speed: input.speed,
      engineId: input.engineId,
      engineSourceCommit: input.engineSourceCommit,
      models: input.models,
    }),
  );
}

interface ExistingNarrationRow {
  readonly id: string;
  readonly size_bytes: number | null;
  readonly meta_json: string | null;
  readonly created_at: string | null;
}

function findNarrationByRequestHash(
  connection: ProjectStoreConnection,
  projectId: string,
  requestHash: string,
): ExistingNarrationRow | null {
  const row = connection.db
    .prepare(
      "SELECT id, size_bytes, meta_json, created_at FROM assets " +
        "WHERE project_id = ? AND kind = 'audio' " +
        "AND json_extract(meta_json, '$.tts.canonicalRequestHash') = ? LIMIT 1",
    )
    .get(projectId, requestHash) as unknown as ExistingNarrationRow | undefined;
  return row ?? null;
}

function provenanceOf(row: ExistingNarrationRow): TtsProvenance {
  if (row.meta_json === null) {
    throw new TtsError(
      "TTS_INVALID_REQUEST",
      `existing narration ${row.id} carries no provenance record; refusing to reuse it.`,
    );
  }
  const meta = JSON.parse(row.meta_json) as { tts?: TtsProvenance };
  if (meta.tts === undefined) {
    throw new TtsError(
      "TTS_INVALID_REQUEST",
      `existing narration ${row.id} carries no tts provenance; refusing to reuse it.`,
    );
  }
  return meta.tts;
}

function resultFromExisting(
  row: ExistingNarrationRow,
  request: SynthesizeNarrationRequest,
  speed: number,
  normalizedText: string,
  unnormalizedFragments: readonly string[],
  canonicalHash: string,
): NarrationResult {
  const provenance = provenanceOf(row);
  return {
    audioAssetRef: row.id,
    timingAssetRef: null,
    timingNoneReason: provenance.timing.reason,
    provenanceRef: null,
    voiceId: request.voiceId,
    language: request.language,
    speed,
    normalizedText,
    unnormalizedFragments,
    canonicalRequestHash: canonicalHash,
    audioAssetHash: row.id,
    sizeBytes: row.size_bytes ?? 0,
    created: false,
    provenance,
  };
}

function assertWorkspace(workspace: unknown): string {
  if (typeof workspace !== "string" || workspace.length === 0) {
    throw new TtsError(
      "TTS_WORKSPACE_REQUIRED",
      "a scratch workspace directory must be supplied by the host for the engine output (I-3).",
    );
  }
  try {
    if (!statSync(workspace).isDirectory()) {
      throw new TtsError(
        "TTS_WORKSPACE_REQUIRED",
        `workspace ${JSON.stringify(workspace)} is not a directory.`,
      );
    }
  } catch (error) {
    if (error instanceof TtsError) throw error;
    throw new TtsError(
      "TTS_WORKSPACE_REQUIRED",
      `workspace ${JSON.stringify(workspace)} does not exist or is unreadable (I-3).`,
    );
  }
  return workspace;
}

/**
 * Synthesises one narration clip through the local producer and ingests it to the
 * CAS. Fails closed with a typed {@link TtsError} on any violation; nothing is
 * admitted and no cost event is recorded on failure.
 */
export async function synthesizeNarration(
  connection: ProjectStoreConnection,
  casRoot: string,
  request: SynthesizeNarrationRequest,
  options: SynthesizeNarrationOptionsInternal = {},
): Promise<NarrationResult> {
  if (request === null || typeof request !== "object") {
    throw new TtsError("TTS_INVALID_REQUEST", "request must be an object.");
  }
  const voiceId = requireString(request.voiceId, "voiceId");
  const registeredVoice: TtsVoiceEntry | null = getTtsVoice(voiceId);
  if (registeredVoice === null) {
    throw new TtsError(
      "TTS_VOICE_NOT_REGISTERED",
      `voiceId ${JSON.stringify(voiceId)} is not a registered voice; only registered voices may be used.`,
    );
  }
  // The test seam may only adjust the weights hash of the already-registered voice
  // (it can never introduce an unregistered voice).
  const voice: TtsVoiceEntry =
    options.voiceEntryOverride !== undefined && options.voiceEntryOverride.voiceId === voiceId
      ? options.voiceEntryOverride
      : registeredVoice;
  if (!isTtsLanguage(request.language) || !voice.languages.includes(request.language)) {
    throw new TtsError(
      "TTS_LANGUAGE_UNSUPPORTED",
      `language ${JSON.stringify(request.language)} is not supported by voice ${JSON.stringify(voiceId)} ` +
        `(supported: ${voice.languages.join(", ")}).`,
    );
  }
  const speed = resolveSpeed(request);
  assertSafeNarrationText(request.text);

  const { text: normalizedText, unnormalizedFragments } = normalizeNarration(request.text);

  const runner: TtsEngineRunner | undefined = options.runner;
  if (runner === undefined) {
    throw new TtsError(
      "TTS_RUNNER_UNAVAILABLE",
      "no engine runner seam was supplied; refusing to synthesise (phase A requires the seam).",
    );
  }
  const pinsConfig: TtsEnginePinsConfig | undefined = options.pins;
  if (pinsConfig === undefined) {
    throw new TtsError("TTS_ENGINE_PINS_UNAVAILABLE", "no engine PINS configuration was supplied.");
  }
  const cost: TtsCostRecorder | undefined = options.cost;
  if (cost === undefined) {
    throw new TtsError(
      "TTS_COST_UNAVAILABLE",
      "no FP31 cost recorder was supplied; a local run must still be recorded and may not bypass FP31.",
    );
  }
  const context: TtsContext | undefined = options.context;
  if (context === undefined) {
    throw new TtsError(
      "TTS_INVALID_REQUEST",
      "host/session context (projectId, sessionId) is required.",
    );
  }
  const projectId = requireString(context.projectId, "context.projectId");
  const sessionId = requireString(context.sessionId, "context.sessionId");
  const workspace = assertWorkspace(options.workspace);

  // Engine pins are verified before every run (fail closed, I-10). FP30-FIX-02
  // §6 item 5(b) additionally ties the selected voice's weights hash to the real
  // checkpoint pin.
  const pinSet = verifyEnginePins(pinsConfig);
  assertVoiceWeightsPinned(voice, pinSet, pinsConfig.checkpointKey ?? DEFAULT_MELO_CHECKPOINT_KEY);
  const models = sortedModels(pinSet);

  const normalizedTextHash = sha256Prefixed(normalizedText);
  const canonicalHash = canonicalRequestHash({
    normalizedTextHash,
    voiceId,
    language: request.language,
    speed,
    engineId: voice.engineId,
    engineSourceCommit: pinSet.engineSourceCommit,
    models,
  });

  // REUSE, not dedupe: an existing audio asset for this exact request is returned
  // without launching the engine or recording a second cost event (ACR §6 item 8).
  const existing = findNarrationByRequestHash(connection, projectId, canonicalHash);
  if (existing !== null) {
    return resultFromExisting(
      existing,
      request,
      speed,
      normalizedText,
      unnormalizedFragments,
      canonicalHash,
    );
  }

  const now = options.now ?? (() => Date.now());
  const createdAt = options.createdAt ?? new Date(now()).toISOString();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const producerRunId = randomBytes(16).toString("hex");
  const outputPath = join(workspace, `narration-${producerRunId}.wav`);

  let run;
  try {
    run = await runner.run({
      normalizedText,
      voiceId,
      language: request.language,
      speed,
      speakerId: voice.speakerId,
      outputPath,
      timeoutMs,
      maxOutputBytes,
    });
  } catch (error) {
    tryUnlink(outputPath);
    throw new TtsError(
      "TTS_RUNNER_FAILED",
      `the engine runner threw: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
  if (run.timedOut || run.exitCode !== 0) {
    tryUnlink(outputPath);
    throw new TtsError(
      "TTS_RUNNER_FAILED",
      `the engine run failed (exit ${run.exitCode}, timedOut=${run.timedOut}); stderr: ` +
        run.stderr.trim().slice(0, 512),
    );
  }
  if (!existsSync(outputPath)) {
    throw new TtsError(
      "TTS_OUTPUT_MISSING",
      `the engine reported success but produced no output at ${JSON.stringify(outputPath)}.`,
    );
  }
  const outputBytes = readFileSync(outputPath);
  if (outputBytes.byteLength > maxOutputBytes) {
    tryUnlink(outputPath);
    throw new TtsError(
      "TTS_OUTPUT_TOO_LARGE",
      `the engine output is ${outputBytes.byteLength} bytes, over the ${maxOutputBytes}-byte ceiling (I-4).`,
    );
  }
  const outputHash = computeContentHash(outputBytes);

  const provenance: TtsProvenance = {
    producerKind: "local",
    engine: {
      id: voice.engineId,
      name: voice.engineName,
      version: run.engineVersion,
      sourceCommit: pinSet.engineSourceCommit,
    },
    models,
    voiceId,
    language: request.language,
    speed,
    rawTextHash: sha256Prefixed(request.text),
    normalizedTextHash,
    unnormalizedFragments,
    canonicalRequestHash: canonicalHash,
    producerRunId,
    isolationProfile: null,
    license: { id: voice.licenseId, attribution: voice.attribution },
    timing: run.timing,
    generatedAt: createdAt,
  };

  let ingested;
  try {
    ingested = ingestAsset(
      connection,
      casRoot,
      {
        projectId,
        source: outputPath,
        declaredKind: "audio",
        declaredMimeType: "audio/wav",
        license: voice.licenseId,
        attribution: voice.attribution,
        meta: { tts: provenance },
        createdAt,
      },
      {
        allowedSourceRoots: [workspace],
        ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
        ...(options.maxWallClockMs !== undefined ? { maxWallClockMs: options.maxWallClockMs } : {}),
      },
    );
  } finally {
    tryUnlink(outputPath);
  }

  if (ingested.ref !== outputHash) {
    throw new TtsError(
      "TTS_RUNNER_FAILED",
      `the ingested audio (${ingested.ref}) does not match the produced bytes (${outputHash}); ` +
        "refusing to hand back a mismatched asset.",
    );
  }
  // Phase B: the FP30 gate admits the sandbox output into CAS before this flow
  // runs, so the row can already exist with no declaration. `ingestAsset` is
  // idempotent by content address and does not rewrite an existing row, so the
  // licence, attribution and the embedded `tts` provenance are completed here.
  if (!ingested.created) {
    updateAssetDeclaration(connection, {
      projectId,
      assetRef: ingested.ref,
      license: voice.licenseId,
      attribution: voice.attribution,
      meta: { tts: provenance },
    });
  }

  // The FP31 genuine zero-cost LOCAL_COMPUTE event (integer micros exactly 0).
  // `unit` carries the cost class because FP31 has no cost-class column and this
  // must not add one (ACR §6 item 6, no migration).
  await cost.recordCostEvent({
    projectId,
    logicalPaidOperationId: `local-tts:${canonicalHash}`,
    provider: voice.engineId,
    unit: "LOCAL_COMPUTE",
    quantity: 1,
    amount: { currency: options.costCurrency ?? "USD", micros: 0 },
    credentialAlias: "local-no-credential",
    sessionId,
    ...(context.revisionId !== undefined ? { revisionId: context.revisionId } : {}),
    ...(context.shotId !== undefined ? { shotId: context.shotId } : {}),
    occurredAt: createdAt,
  });

  return {
    audioAssetRef: ingested.ref,
    timingAssetRef: null,
    timingNoneReason: run.timing.kind === "none" ? run.timing.reason : null,
    provenanceRef: null,
    voiceId,
    language: request.language,
    speed,
    normalizedText,
    unnormalizedFragments,
    canonicalRequestHash: canonicalHash,
    audioAssetHash: ingested.ref,
    sizeBytes: ingested.sizeBytes,
    created: ingested.created,
    provenance,
  };
}
