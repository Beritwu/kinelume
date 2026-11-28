// FP23-audio-document-model — the AudioDocument model and its runtime validator
// (ACR-FACTORY-FP23-001 section 6 items 1 and 4; node document section 6).
//
// The JSON Schema contract lives at ../../schema/audio-document.schema.json (AI-05
// "JSON Schema + 运行时校验"). This module is the authoritative RUNTIME validator:
// it enforces the shape AND the semantic rules a JSON Schema cannot express as
// cleanly, and it is the gate a document must pass before any byte is stored.
//
// Time is frame-domain integers, consistent with Shot (ACR approval condition).
// Clip sources are content-addressed references to asset bytes in CAS; bytes are
// never inline (AI-10) and no parameter may carry an expression/code string (I-9).
//
// Field set (ACR-FACTORY-FP23-001 section 6 item 1, the minimal set): track `id`,
// `kind`, `clips` with `sourceRef`, `startFrame`, `durationInFrames`, `gain`,
// `fade`. The richer research set (duck/pan/rate/loudness/subtitle refs) is
// deliberately NOT included; each such field is added only by its owning node
// (FP24/FP25/FP34).
import { isCasHash } from "../cas/hash.js";
import { AudioDocumentError } from "./errors.js";

/** Frozen AudioDocument schema version (mirrors project.schema.json). */
export const AUDIO_DOCUMENT_SCHEMA_VERSION = "0.1";

/** The closed track-kind set (ACR-FACTORY-FP23-001 section 8). */
export const AUDIO_TRACK_KINDS = ["narration", "music", "effect"] as const;
export type AudioTrackKind = (typeof AUDIO_TRACK_KINDS)[number];

/** A linear fade window in frames. */
export interface AudioFade {
  readonly fadeInFrames: number;
  readonly fadeOutFrames: number;
}

/**
 * A clip of one source asset on a track. `sourceRef` is the `sha256:` content
 * address of the asset bytes in CAS; `startFrame`/`durationInFrames` are the
 * frame-domain placement; `gain` is linear.
 */
export interface AudioClip {
  readonly sourceRef: string;
  readonly startFrame: number;
  readonly durationInFrames: number;
  readonly gain: number;
  readonly fade?: AudioFade;
}

/** One audio track: an ordered list of clips plus its closed kind. */
export interface AudioTrack {
  readonly id: string;
  readonly kind: AudioTrackKind;
  readonly clips: readonly AudioClip[];
}

/** The revisioned, CAS-addressed audio document. */
export interface AudioDocument {
  readonly schemaVersion: typeof AUDIO_DOCUMENT_SCHEMA_VERSION;
  readonly tracks: readonly AudioTrack[];
}

// Characters that never appear in a legal AudioDocument string (a track id, a
// `sha256:` ref, the schema version, a kind enum): operators, brackets, quotes,
// backslash, `$` and any whitespace. Their presence means the string is an
// expression or code fragment, which I-9 forbids in IR parameters. Because every
// legitimate field here is a plain token, this single gate is both the I-9
// expression rejection and the "ids are plain identifiers" rule.
const EXPRESSION_OR_CODE = /[(){}[\]<>;=+*/%^!&|~`$\\\s]/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(code: AudioDocumentError["code"], message: string, path: string | null): never {
  throw new AudioDocumentError(code, message, path);
}

function assertNonEmptyString(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) {
    fail("invalid-document", `${path} must be a non-empty string.`, path);
  }
}

function assertFrameInteger(value: unknown, path: string, minimum: number): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    fail(
      "invalid-document",
      `${path} must be a safe integer >= ${minimum} (frame domain), got ${JSON.stringify(value)}.`,
      path,
    );
  }
}

function assertFiniteNumber(value: unknown, path: string, minimum: number): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum) {
    fail(
      "invalid-document",
      `${path} must be a finite number >= ${minimum}, got ${JSON.stringify(value)}.`,
      path,
    );
  }
}

function validateFade(value: unknown, path: string): void {
  if (!isPlainObject(value)) {
    fail("invalid-document", `${path} must be an object.`, path);
  }
  const allowed = new Set(["fadeInFrames", "fadeOutFrames"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      fail("invalid-document", `${path}.${key} is not a recognised fade field.`, `${path}.${key}`);
    }
  }
  assertFrameInteger(value["fadeInFrames"], `${path}.fadeInFrames`, 0);
  assertFrameInteger(value["fadeOutFrames"], `${path}.fadeOutFrames`, 0);
}

function validateClip(value: unknown, path: string): void {
  if (!isPlainObject(value)) {
    fail("invalid-document", `${path} must be an object.`, path);
  }
  const allowed = new Set(["sourceRef", "startFrame", "durationInFrames", "gain", "fade"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      fail("invalid-document", `${path}.${key} is not a recognised clip field.`, `${path}.${key}`);
    }
  }

  const sourceRef = value["sourceRef"];
  if (typeof sourceRef !== "string" || !isCasHash(sourceRef)) {
    fail(
      "unknown-asset-ref",
      `${path}.sourceRef must be a "sha256:<64 lowercase hex>" content address of an asset ` +
        `in CAS, got ${JSON.stringify(sourceRef)}.`,
      `${path}.sourceRef`,
    );
  }

  assertFrameInteger(value["startFrame"], `${path}.startFrame`, 0);
  const duration = value["durationInFrames"];
  if (typeof duration !== "number" || !Number.isSafeInteger(duration) || duration <= 0) {
    fail(
      "invalid-duration",
      `${path}.durationInFrames must be a positive integer (> 0), got ${JSON.stringify(duration)}.`,
      `${path}.durationInFrames`,
    );
  }
  assertFiniteNumber(value["gain"], `${path}.gain`, 0);

  if (Object.prototype.hasOwnProperty.call(value, "fade")) {
    validateFade(value["fade"], `${path}.fade`);
  }
}

function assertNoOverlap(clips: readonly AudioClip[], path: string): void {
  const ordered = [...clips].sort((a, b) =>
    a.startFrame === b.startFrame ? 0 : a.startFrame < b.startFrame ? -1 : 1,
  );
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1] as AudioClip;
    const current = ordered[index] as AudioClip;
    const previousEnd = previous.startFrame + previous.durationInFrames;
    if (current.startFrame < previousEnd) {
      fail(
        "overlapping-clips",
        `${path}: clip at frame ${current.startFrame} overlaps the previous clip ` +
          `[${previous.startFrame}, ${previousEnd}) in the same track.`,
        path,
      );
    }
  }
}

function assertNoExpressionStrings(value: unknown, path: string): void {
  if (typeof value === "string") {
    if (EXPRESSION_OR_CODE.test(value)) {
      fail(
        "expression-string",
        `${path} contains an expression or code fragment ${JSON.stringify(value)}; IR parameters ` +
          `must be typed values, never expressions (I-9).`,
        path,
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoExpressionStrings(entry, `${path}/${index}`));
    return;
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      assertNoExpressionStrings(value[key], `${path}/${key}`);
    }
  }
}

/**
 * Validates `value` as an AudioDocument, throwing {@link AudioDocumentError} with
 * a structured code on the first violation. Fail-closed: a caller must run this
 * before making the document reachable anywhere.
 */
export function assertAudioDocument(value: unknown): asserts value is AudioDocument {
  if (!isPlainObject(value)) {
    fail("invalid-document", "an AudioDocument must be a JSON object.", "/");
  }
  const allowedTop = new Set(["schemaVersion", "tracks"]);
  for (const key of Object.keys(value)) {
    if (!allowedTop.has(key)) {
      fail("invalid-document", `/${key} is not a recognised AudioDocument field.`, `/${key}`);
    }
  }
  if (value["schemaVersion"] !== AUDIO_DOCUMENT_SCHEMA_VERSION) {
    fail(
      "invalid-document",
      `/schemaVersion must be ${JSON.stringify(AUDIO_DOCUMENT_SCHEMA_VERSION)}, got ` +
        `${JSON.stringify(value["schemaVersion"])}.`,
      "/schemaVersion",
    );
  }

  const tracks = value["tracks"];
  if (!Array.isArray(tracks)) {
    fail("invalid-document", "/tracks must be an array.", "/tracks");
  }

  const seenIds = new Set<string>();
  tracks.forEach((track, trackIndex) => {
    const trackPath = `/tracks/${trackIndex}`;
    if (!isPlainObject(track)) {
      fail("invalid-document", `${trackPath} must be an object.`, trackPath);
    }
    const allowedTrack = new Set(["id", "kind", "clips"]);
    for (const key of Object.keys(track)) {
      if (!allowedTrack.has(key)) {
        fail("invalid-document", `${trackPath}.${key} is not a recognised track field.`, `${trackPath}.${key}`);
      }
    }
    assertNonEmptyString(track["id"], `${trackPath}.id`);
    const id = track["id"] as string;
    if (seenIds.has(id)) {
      fail("duplicate-track-id", `${trackPath}.id ${JSON.stringify(id)} is used by another track.`, `${trackPath}.id`);
    }
    seenIds.add(id);

    const kind = track["kind"];
    if (typeof kind !== "string" || !(AUDIO_TRACK_KINDS as readonly string[]).includes(kind)) {
      fail(
        "unknown-track-kind",
        `${trackPath}.kind must be one of ${AUDIO_TRACK_KINDS.join(", ")}, got ${JSON.stringify(kind)}.`,
        `${trackPath}.kind`,
      );
    }

    const clips = track["clips"];
    if (!Array.isArray(clips)) {
      fail("invalid-document", `${trackPath}.clips must be an array.`, `${trackPath}.clips`);
    }
    clips.forEach((clip, clipIndex) => validateClip(clip, `${trackPath}/clips/${clipIndex}`));
    assertNoOverlap(clips as readonly AudioClip[], `${trackPath}/clips`);
  });

  // I-9 runs after the shape/enum checks so a plain identifier carrying an
  // expression is attributed to the expression gate (removing this call is the
  // counter-proof that the negative case is load-bearing).
  assertNoExpressionStrings(value, "");
}

/** Returns `true` when `value` is a valid AudioDocument. */
export function isAudioDocument(value: unknown): value is AudioDocument {
  try {
    assertAudioDocument(value);
    return true;
  } catch {
    return false;
  }
}

function normalizeFade(fade: AudioFade): Record<string, unknown> {
  return { fadeInFrames: fade.fadeInFrames, fadeOutFrames: fade.fadeOutFrames };
}

function normalizeClip(clip: AudioClip): Record<string, unknown> {
  const normalized: Record<string, unknown> = {
    sourceRef: clip.sourceRef,
    startFrame: clip.startFrame,
    durationInFrames: clip.durationInFrames,
    gain: clip.gain,
  };
  if (clip.fade !== undefined) {
    normalized["fade"] = normalizeFade(clip.fade);
  }
  return normalized;
}

function normalizeTrack(track: AudioTrack): Record<string, unknown> {
  return {
    id: track.id,
    kind: track.kind,
    clips: track.clips.map(normalizeClip),
  };
}

/**
 * Canonical JSON text of an AudioDocument: keys emitted in the frozen declaration
 * order so the same logical document always hashes to the same content address.
 * `assertAudioDocument` must have accepted `document` first.
 */
export function canonicalizeAudioDocument(document: AudioDocument): string {
  return JSON.stringify({
    schemaVersion: document.schemaVersion,
    tracks: document.tracks.map(normalizeTrack),
  });
}
