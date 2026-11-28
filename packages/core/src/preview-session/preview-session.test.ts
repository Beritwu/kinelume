// N05-06 Preview Session Contract — tests.
//
// Covers node doc §10 (Tests Required) and §11 (Acceptance Criteria):
//   - a preview-session artifact never triggers the N05-05 provenance-receipt path (only
//     lightweight N04-04 diagnostics are recorded),
//   - every render in a session keeps the session-fixed `preview_mode` (no silent switch to the
//    成片 path),
//   - session state transitions (seek / param adjust) never append an N02 Project revision
//     (asserted against a real SQLite revision count),
//   - the `isReferenceEligible` judgment interface is callable through its frozen signature (a
//     mock judge suffices; this node asserts no algorithm),
//   - a static scan proves no API in this node's diff requires frame bytes over a JSON-RPC /
//     Protobuf message boundary (AI-18),
//   - ending a session marks its artifacts discardable and distinct from published artifacts.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";
import { FrameClockError, type FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import {
  listRevisionHistory,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  DEFAULT_PREVIEW_MODE,
  referenceEligibleFor,
  type AdapterOutput,
  type ContentHash,
  type PreviewMode,
} from "../renderer-adapter/index.js";
import {
  PREVIEW_ARTIFACT_ENTERS_FINAL_CHAIN,
  PREVIEW_SESSION_PRODUCES_PROJECT_REVISION,
  PreviewSessionError,
  activatePreviewSession,
  behaviorForRenderPath,
  consumePreviewArtifact,
  discardPreviewSession,
  endPreviewSession,
  evaluateReferenceEligibility,
  isPreviewSessionArtifact,
  isPreviewSessionConsumable,
  recordPreviewRender,
  seekPreviewSession,
  startPreviewSession,
  updatePreviewSessionParams,
  type isReferenceEligible,
  type PreviewSession,
  type PreviewSessionErrorCode,
} from "./index.js";
import { createProjectCommandApi } from "../index.js";

const CONFIG: FrameClockConfig = { fps: 30, durationInFrames: 90, width: 320, height: 180 };
const ZERO_HASH = `sha256:${"0".repeat(64)}` as ContentHash;

function stillOutput(
  preview_mode: PreviewMode,
  frame = 0,
  diagnostics: readonly DiagnosticEnvelope[] = [],
): AdapterOutput {
  return {
    kind: "still",
    rendererId: "mock",
    rendererVersion: "1.0.0",
    preview_mode,
    reference_eligible: referenceEligibleFor(preview_mode),
    diagnostics,
    frame,
    contentHash: ZERO_HASH,
    format: "png",
  };
}

function activeSession(preview_mode: PreviewMode = DEFAULT_PREVIEW_MODE): PreviewSession {
  return activatePreviewSession(
    startPreviewSession({
      sessionId: "s1",
      projectId: "p1",
      config: CONFIG,
      seed: "seed",
      preview_mode,
    }),
  );
}

describe("N05-06 preview session lifecycle (§6.1)", () => {
  it("starts in `created` with the frozen default preview mode and no artifacts", () => {
    const session = startPreviewSession({
      sessionId: "s1",
      projectId: "p1",
      config: CONFIG,
      seed: "seed",
    });
    expect(session.state).toBe("created");
    expect(session.preview_mode).toBe(DEFAULT_PREVIEW_MODE);
    expect(session.artifacts).toHaveLength(0);
    expect(session.cursorFrame).toBe(0);
  });

  it("rejects a non-preview `preview_mode` (the frozen enum has no `false`)", () => {
    expect(() =>
      startPreviewSession({
        sessionId: "s1",
        projectId: "p1",
        config: CONFIG,
        seed: "seed",
        preview_mode: false as unknown as PreviewMode,
      }),
    ).toThrow(PreviewSessionError);
  });

  it("reuses the N04-01 frame-clock validation for its config", () => {
    expect(() =>
      startPreviewSession({
        sessionId: "s1",
        projectId: "p1",
        config: { ...CONFIG, durationInFrames: 0 },
        seed: "seed",
      }),
    ).toThrow(FrameClockError);
  });

  it("transitions created → active → ended → discarded and refuses out-of-order transitions", () => {
    const created = startPreviewSession({
      sessionId: "s1",
      projectId: "p1",
      config: CONFIG,
      seed: "seed",
    });
    const active = activatePreviewSession(created);
    expect(active.state).toBe("active");

    const ended = endPreviewSession(active);
    expect(ended.state).toBe("ended");
    expect(discardPreviewSession(ended).state).toBe("discarded");

    expect(() => activatePreviewSession(active)).toThrow(PreviewSessionError);
    expect(() => discardPreviewSession(active)).toThrow(PreviewSessionError);
    expect(() => recordPreviewRender(ended, stillOutput(DEFAULT_PREVIEW_MODE))).toThrow(
      PreviewSessionError,
    );
  });
});

describe("N05-06 preview_mode consistency + lightweight diagnostics (§6.1/§6.2, §11.1)", () => {
  it("marks every render in a session with the session-fixed preview_mode", () => {
    let session = activeSession("same_backend_lowres");
    session = recordPreviewRender(session, stillOutput("same_backend_lowres", 0));
    session = recordPreviewRender(session, stillOutput("same_backend_lowres", 1));

    expect(session.artifacts).toHaveLength(2);
    for (const artifact of session.artifacts) {
      expect(artifact.preview_mode).toBe("same_backend_lowres");
      expect(artifact.lifetime).toBe("session_scoped");
      expect(artifact.discardable).toBe(false);
      expect(isPreviewSessionArtifact(artifact)).toBe(true);
    }
  });

  it("refuses a render output whose preview_mode would switch the session path", () => {
    const session = activeSession(DEFAULT_PREVIEW_MODE);
    expect(() => recordPreviewRender(session, stillOutput("approximate_live"))).toThrow(
      PreviewSessionError,
    );
    // and leaves the session unchanged
    expect(session.artifacts).toHaveLength(0);
  });

  it("accumulates only lightweight N04-04 diagnostics — never a provenance receipt", () => {
    const diagnostic: DiagnosticEnvelope = {
      phase: "capture",
      severity: "warning",
      code: "FRAME_CAPTURE_SLOW",
      message: "slow frame",
      frame: 0,
    };
    let session = activeSession();
    session = recordPreviewRender(session, stillOutput(DEFAULT_PREVIEW_MODE, 0, [diagnostic]));
    expect(session.diagnostics).toEqual([diagnostic]);

    const behavior = behaviorForRenderPath("preview");
    expect(behavior.producesProvenanceReceipt).toBe(false);
    expect(behavior.recordsLightweightDiagnostics).toBe(true);
    expect(behavior.artifactLifetime).toBe("session_scoped");
    expect(PREVIEW_ARTIFACT_ENTERS_FINAL_CHAIN).toBe(false);
  });
});

describe("N05-06 behavior differs from the final-export path (§6.2)", () => {
  it("declares receipt + published lifetime only for final_export", () => {
    const preview = behaviorForRenderPath("preview");
    const finalExport = behaviorForRenderPath("final_export");

    expect(preview.qualityOrSpeedMayDiffer).toBe(true);
    expect(finalExport.qualityOrSpeedMayDiffer).toBe(false);
    expect(finalExport.artifactLifetime).toBe("published");
    expect(finalExport.producesProvenanceReceipt).toBe(true);
    expect(preview.artifactLifetime).not.toBe(finalExport.artifactLifetime);

    // AI-18: neither path moves frame bytes across a message boundary.
    expect(preview.frameTransport).toBe("in_process_reference");
    expect(finalExport.frameTransport).toBe("in_process_reference");
  });
});

describe("N05-06 reference-eligibility judgment interface (§6.3/§9, §11.3)", () => {
  it("exposes a callable type-only signature consumable by a mock N06 judge", () => {
    const mockJudge: isReferenceEligible = (output) => output.reference_eligible;
    expect(evaluateReferenceEligibility(mockJudge, stillOutput("same_pipeline_lowq"))).toBe(true);
    expect(evaluateReferenceEligibility(mockJudge, stillOutput("approximate_live"))).toBe(false);

    // A second mock proves the pass-through adds no algorithm of its own.
    const alwaysFalse: isReferenceEligible = () => false;
    const alwaysTrue: isReferenceEligible = () => true;
    const output = stillOutput("same_pipeline_lowq");
    expect(evaluateReferenceEligibility(alwaysFalse, output)).toBe(false);
    expect(evaluateReferenceEligibility(alwaysTrue, output)).toBe(true);
  });
});

describe("N05-06 no N02 Project revision (§6.5, AI-02, §11.2)", () => {
  let tempDir: string;
  let connection: ProjectStoreConnection;

  afterEach(() => {
    connection.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("keeps the Project revision count unchanged across session operations", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "motion-n05-06-"));
    connection = openProjectStore(join(tempDir, "store.sqlite"));
    runMigrations(connection);
    const api = createProjectCommandApi(connection);
    await api.createProject({
      id: "p1",
      composition: { width: 320, height: 180, fps: 30, durationInFrames: 90 },
      seed: 7,
    });

    const revisionsBefore = listRevisionHistory(connection, "p1").length;
    expect(revisionsBefore).toBe(1);

    let session = activeSession();
    session = seekPreviewSession(session, 12);
    session = updatePreviewSessionParams(session, { quality: "low", showGuides: true });
    session = recordPreviewRender(session, stillOutput(DEFAULT_PREVIEW_MODE, 12));
    session = endPreviewSession(session);
    session = discardPreviewSession(session);

    expect(session.cursorFrame).toBe(12);
    expect(session.previewParams).toEqual({ quality: "low", showGuides: true });
    expect(session.projectId).toBe("p1");

    const revisionsAfter = listRevisionHistory(connection, "p1").length;
    expect(revisionsAfter).toBe(revisionsBefore);
    expect(PREVIEW_SESSION_PRODUCES_PROJECT_REVISION).toBe(false);
  });
});

describe("N05-06 artifact lifetime (§11.5)", () => {
  it("marks session artifacts discardable once ended, distinct from published artifacts", () => {
    let session = activeSession();
    session = recordPreviewRender(session, stillOutput(DEFAULT_PREVIEW_MODE));
    const ended = endPreviewSession(session);

    expect(ended.artifacts.every((artifact) => artifact.discardable)).toBe(true);
    expect(ended.artifacts.every((artifact) => artifact.lifetime === "session_scoped")).toBe(true);
    expect(behaviorForRenderPath("final_export").artifactLifetime).toBe("published");
  });
});

describe("N05-06 discard terminal invalidation (FIX-01-R3, §6.1)", () => {
  it("exposes no raw AdapterOutput on the public artifact handle", () => {
    let session = activeSession();
    session = recordPreviewRender(session, stillOutput(DEFAULT_PREVIEW_MODE, 0));
    const artifact = session.artifacts[0]!;

    // FIX-01-R3: the public artifact is an opaque handle; the raw output must not be reachable
    // off it directly (R2 FAIL: `artifact.output` was public).
    expect("output" in artifact).toBe(false);
    expect((artifact as unknown as Record<string, unknown>).output).toBeUndefined();
    expect(Object.keys(artifact)).not.toContain("output");
    expect(isPreviewSessionArtifact(artifact)).toBe(true);
  });

  it("rejects consuming an artifact handle captured before the session was discarded", () => {
    let session = activeSession();
    session = recordPreviewRender(session, stillOutput(DEFAULT_PREVIEW_MODE, 0));
    const captured = session.artifacts[0]!;

    const discarded = discardPreviewSession(endPreviewSession(session));

    expect(isPreviewSessionConsumable(discarded)).toBe(false);
    let code: PreviewSessionErrorCode | undefined;
    try {
      consumePreviewArtifact(discarded, captured);
    } catch (error) {
      code = (error as PreviewSessionError).code;
    }
    expect(code).toBe("PREVIEW_SESSION_ARTIFACT_NOT_CONSUMABLE");
  });

  it("rejects consumption through a stale pre-discard session snapshot after discard", () => {
    let session = activeSession();
    session = recordPreviewRender(session, stillOutput(DEFAULT_PREVIEW_MODE, 0));
    const staleActive = session; // live-looking snapshot retained before discard
    const captured = session.artifacts[0]!;

    discardPreviewSession(endPreviewSession(session));

    // The logical session was discarded; no retained snapshot may resolve the handle, so the
    // immutable-snapshot shape cannot be used to bypass the gate.
    expect(isPreviewSessionConsumable(staleActive)).toBe(false);
    expect(() => consumePreviewArtifact(staleActive, captured)).toThrowError(
      expect.objectContaining({ code: "PREVIEW_SESSION_ARTIFACT_NOT_CONSUMABLE" }),
    );
  });

  it("still consumes a live session's artifact handle before discard (§11.5)", () => {
    const output = stillOutput(DEFAULT_PREVIEW_MODE, 0);
    let session = activeSession();
    session = recordPreviewRender(session, output);
    const live = session.artifacts[0]!;
    expect(consumePreviewArtifact(session, live)).toBe(output);

    const ended = endPreviewSession(session);
    expect(isPreviewSessionConsumable(ended)).toBe(true);
    expect(consumePreviewArtifact(ended, ended.artifacts[0]!)).toBe(output);
  });

  it("rejects a handle that does not belong to the consuming session", () => {
    let first = activeSession();
    first = recordPreviewRender(first, stillOutput(DEFAULT_PREVIEW_MODE, 0));
    const foreign = first.artifacts[0]!;

    let second = activeSession();
    second = recordPreviewRender(second, stillOutput(DEFAULT_PREVIEW_MODE, 1));

    expect(() => consumePreviewArtifact(second, foreign)).toThrowError(
      expect.objectContaining({ code: "PREVIEW_SESSION_ARTIFACT_NOT_CONSUMABLE" }),
    );
  });
});

describe("N05-06 static check: no message-boundary frame API (§11.4, AI-18)", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const files = readdirSync(here).filter(
    (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
  );

  const forbidden: ReadonlyArray<{ label: string; pattern: RegExp }> = [
    {
      label: "RPC/Protobuf transport import",
      pattern: /from\s+["'][^"']*(?:json-?rpc|protobuf|grpc|msgpack|flatbuffers)[^"']*["']/i,
    },
    {
      label: "frame serialization API",
      pattern:
        /\b(?:serializeFrame|deserializeFrame|frameToJson|frameFromJson|encodeFrameBytes|decodeFrameBytes|encodeFrame|decodeFrame|toJSON|toJson)\b/,
    },
    { label: "raw frame byte buffer", pattern: /\bBuffer\s*\.|["']node:buffer["']/ },
    { label: "Project-store write channel", pattern: /project-store/ },
  ];

  it.each(files)("contains no forbidden API: %s", (name) => {
    const source = readFileSync(join(here, name), "utf8");
    for (const { label, pattern } of forbidden) {
      expect(source, `${name} must not contain ${label}`).not.toMatch(pattern);
    }
  });
});
