// FP25-caption-track �?model, sidecar and store tests (node document §10/§11).
//
// Covers the fail-closed negatives the node requires (overlapping cues, end
// before start, cue beyond duration, empty text, markup injection) plus the
// sidecar serializer/parser round-trip (a standard parse of the produced SRT /
// WebVTT recovers the track's frame times through the fixed rounding rule) and
// the CAS store + per-revision reference.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CaptionTrackError,
  assertCaptionTrack,
  escapeCaptionText,
  frameToMilliseconds,
  getCaptionTrack,
  getCaptionTrackRef,
  parseCaptionSidecar,
  putCaptionSidecar,
  putCaptionTrack,
  serializeCaptionSidecar,
  type CaptionTrack,
} from "./index.js";
import {
  insertRevision,
  openProjectStore,
  runMigrations,
  type ProjectSnapshot,
  type ProjectStoreConnection,
} from "../index.js";

const PROJECT_ID = "proj-fp25";

const SNAPSHOT: ProjectSnapshot = {
  schemaVersion: "0.1",
  id: PROJECT_ID,
  composition: { width: 64, height: 64, fps: 30, durationInFrames: 60 },
  seed: 1,
  assets: [],
  shots: [],
};

let tempDir: string;
let casRoot: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp25-"));
  casRoot = mkdtempSync(join(tmpdir(), "motion-fp25-cas-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  rmSync(casRoot, { recursive: true, force: true });
});

function validTrack(): CaptionTrack {
  return {
    schemaVersion: "0.1",
    language: "en",
    cues: [
      { startFrame: 0, endFrame: 30, text: "Hello world" },
      { startFrame: 30, endFrame: 60, text: "Second line", words: [{ text: "Second", startFrame: 30, endFrame: 45 }, { text: "line", startFrame: 45, endFrame: 60 }] },
    ],
  };
}

function expectCaptionError(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error("expected a CaptionTrackError");
  } catch (error) {
    expect(error).toBeInstanceOf(CaptionTrackError);
    expect((error as CaptionTrackError).code).toBe(code);
  }
}

describe("FP25 CaptionTrack model validator", () => {
  it("accepts a valid track and rejects unknown fields", () => {
    expect(() => assertCaptionTrack(validTrack())).not.toThrow();
    expectCaptionError(
      () => assertCaptionTrack({ ...validTrack(), extra: 1 }),
      "invalid-document",
    );
  });

  it("rejects a non-BCP-47 language", () => {
    expectCaptionError(
      () => assertCaptionTrack({ ...validTrack(), language: "not a tag" }),
      "invalid-language",
    );
  });

  it("fails closed on overlapping cues", () => {
    expectCaptionError(
      () =>
        assertCaptionTrack({
          schemaVersion: "0.1",
          language: "en",
          cues: [
            { startFrame: 0, endFrame: 30, text: "a" },
            { startFrame: 20, endFrame: 40, text: "b" },
          ],
        }),
      "overlapping-cues",
    );
  });

  it("fails closed on end before start (and zero-length cues)", () => {
    expectCaptionError(
      () =>
        assertCaptionTrack({
          schemaVersion: "0.1",
          language: "en",
          cues: [{ startFrame: 40, endFrame: 20, text: "a" }],
        }),
      "cue-end-before-start",
    );
    expectCaptionError(
      () =>
        assertCaptionTrack({
          schemaVersion: "0.1",
          language: "en",
          cues: [{ startFrame: 20, endFrame: 20, text: "a" }],
        }),
      "invalid-cue",
    );
  });

  it("fails closed on empty text after trim", () => {
    expectCaptionError(
      () =>
        assertCaptionTrack({
          schemaVersion: "0.1",
          language: "en",
          cues: [{ startFrame: 0, endFrame: 10, text: "   " }],
        }),
      "empty-cue-text",
    );
  });

  it("fails closed on markup injection but escapes a bare '<' / '&'", () => {
    for (const text of ["<script>alert(1)</script>", "</b>", "a <!--comment", "x --> y", "a\u0007b"]) {
      expectCaptionError(
        () =>
          assertCaptionTrack({
            schemaVersion: "0.1",
            language: "en",
            cues: [{ startFrame: 0, endFrame: 10, text }],
          }),
        "markup-injection",
      );
    }
    // A bare '<' or '&' is legal input and escaped on output, never rejected.
    expect(() =>
      assertCaptionTrack({
        schemaVersion: "0.1",
        language: "en",
        cues: [{ startFrame: 0, endFrame: 10, text: "a < b && c > d" }],
      }),
    ).not.toThrow();
    expect(escapeCaptionText("a < b && c > d")).toBe("a &lt; b &amp;&amp; c &gt; d");
  });

  it("fails closed on a cue beyond the delivered duration", () => {
    expectCaptionError(
      () => assertCaptionTrack(validTrack(), { durationInFrames: 45 }),
      "cue-beyond-duration",
    );
    expect(() => assertCaptionTrack(validTrack(), { durationInFrames: 60 })).not.toThrow();
  });

  it("fails closed on word timings outside the cue or non-monotonic", () => {
    expectCaptionError(
      () =>
        assertCaptionTrack({
          schemaVersion: "0.1",
          language: "en",
          cues: [{ startFrame: 0, endFrame: 10, text: "a b", words: [{ text: "a", startFrame: 0, endFrame: 20 }] }],
        }),
      "invalid-word-timing",
    );
    expectCaptionError(
      () =>
        assertCaptionTrack({
          schemaVersion: "0.1",
          language: "en",
          cues: [
            {
              startFrame: 0,
              endFrame: 20,
              text: "a b",
              words: [
                { text: "a", startFrame: 10, endFrame: 15 },
                { text: "b", startFrame: 5, endFrame: 18 },
              ],
            },
          ],
        }),
      "invalid-word-timing",
    );
  });
});

describe("FP25 sidecar serializer + parser", () => {
  it("round-trips frame times through SRT with the fixed rounding rule", () => {
    const track = validTrack();
    const srt = serializeCaptionSidecar(track, { fps: 30, format: "srt" });
    expect(srt.startsWith("1\n00:00:00,000 --> 00:00:01,000\nHello world\n")).toBe(true);
    const parsed = parseCaptionSidecar(srt, "srt");
    expect(parsed.cues).toHaveLength(2);
    const expected = track.cues.map((cue) => ({
      startMs: frameToMilliseconds(cue.startFrame, 30),
      endMs: frameToMilliseconds(cue.endFrame, 30),
    }));
    expect(parsed.cues.map((c) => ({ startMs: c.startMs, endMs: c.endMs }))).toEqual(expected);
    expect(parsed.cues[0]?.text).toBe("Hello world");
  });

  it("emits a valid WebVTT header and round-trips", () => {
    const vtt = serializeCaptionSidecar(validTrack(), { fps: 30, format: "webvtt" });
    expect(vtt.startsWith("WEBVTT\n\n")).toBe(true);
    expect(vtt).toContain("00:00:00.000 --> 00:00:01.000");
    const parsed = parseCaptionSidecar(vtt, "webvtt");
    expect(parsed.cues).toHaveLength(2);
  });

  it("escapes cue text on output (I-6)", () => {
    const track: CaptionTrack = {
      schemaVersion: "0.1",
      language: "en",
      cues: [{ startFrame: 0, endFrame: 10, text: "a < b && c > d" }],
    };
    const srt = serializeCaptionSidecar(track, { fps: 30, format: "srt" });
    expect(srt).toContain("a &lt; b &amp;&amp; c &gt; d");
    expect(srt).not.toContain("a < b && c > d");
  });

  it("rejects a WebVTT file without the header", () => {
    expect(() => parseCaptionSidecar("00:00:00.000 --> 00:00:01.000\nhi\n", "webvtt")).toThrow(
      CaptionTrackError,
    );
    expect(() => parseCaptionSidecar("not a sidecar", "srt")).toThrow(CaptionTrackError);
  });

  it("rounds half up deterministically", () => {
    // 1 frame at 24 fps = 41.666... ms -> 42 ms (half up).
    expect(frameToMilliseconds(1, 24)).toBe(42);
    expect(frameToMilliseconds(0, 30)).toBe(0);
    expect(frameToMilliseconds(45, 30)).toBe(1500);
  });
});

describe("FP25 CaptionTrack store + per-revision reference", () => {
  function seedStore(): ProjectStoreConnection {
    const connection = openProjectStore(join(tempDir, "store.sqlite"));
    runMigrations(connection);
    connection.db
      .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
      .run(PROJECT_ID, "0.1", JSON.stringify({ width: 64, height: 64, fps: 30, durationInFrames: 60 }), 1);
    return connection;
  }

  it("validates before storage; stores bytes through the shared CAS writer; rejects invalid", () => {
    const connection = seedStore();
    try {
      const admission = putCaptionTrack(connection, casRoot, {
        projectId: PROJECT_ID,
        document: validTrack(),
      });
      expect(admission.ref).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(admission.sizeBytes).toBeGreaterThan(0);
      // The CAS object is registered as a known asset reference for provenance.
      const row = connection.db
        .prepare("SELECT kind FROM cas_assets WHERE content_hash = ?")
        .get(admission.ref) as unknown as { kind: string } | undefined;
      expect(row?.kind).toBe("caption-track");

      expectCaptionError(
        () =>
          putCaptionTrack(connection, casRoot, {
            projectId: PROJECT_ID,
            document: { ...validTrack(), cues: [{ startFrame: 0, endFrame: 30, text: "" }] },
          }),
        "empty-cue-text",
      );
    } finally {
      connection.close();
    }
  });

  it("references the track from a revision and resolves it back; rollback reads the named revision", () => {
    const connection = seedStore();
    try {
      const track = putCaptionTrack(connection, casRoot, {
        projectId: PROJECT_ID,
        document: validTrack(),
      });
      const revision = insertRevision(connection, {
        projectId: PROJECT_ID,
        snapshot: SNAPSHOT,
        parentRevisionId: null,
        createdAt: "2026-10-16T00:00:00.000Z",
        captionTrackRef: track.ref,
      });
      expect(getCaptionTrackRef(connection, PROJECT_ID, revision.revisionId)).toBe(track.ref);
      const resolved = getCaptionTrack(connection, casRoot, {
        projectId: PROJECT_ID,
        revisionId: revision.revisionId,
      });
      expect(resolved.document).toEqual(validTrack());

      // A second revision without a caption track is distinct and reads NULL.
      const revision2 = insertRevision(connection, {
        projectId: PROJECT_ID,
        snapshot: SNAPSHOT,
        parentRevisionId: revision.revisionId,
        createdAt: "2026-10-16T00:00:01.000Z",
      });
      expect(revision2.revisionId).not.toBe(revision.revisionId);
      expect(getCaptionTrackRef(connection, PROJECT_ID, revision2.revisionId)).toBeNull();
    } finally {
      connection.close();
    }
  });

  it("writes and registers a serialized sidecar", () => {
    const connection = seedStore();
    try {
      const bytes = new TextEncoder().encode(
        serializeCaptionSidecar(validTrack(), { fps: 30, format: "srt" }),
      );
      const sidecar = putCaptionSidecar(connection, casRoot, { projectId: PROJECT_ID, bytes });
      expect(sidecar.ref).toMatch(/^sha256:[0-9a-f]{64}$/);
      const row = connection.db
        .prepare("SELECT kind FROM cas_assets WHERE content_hash = ?")
        .get(sidecar.ref) as unknown as { kind: string } | undefined;
      expect(row?.kind).toBe("caption-sidecar");
    } finally {
      connection.close();
    }
  });
});
