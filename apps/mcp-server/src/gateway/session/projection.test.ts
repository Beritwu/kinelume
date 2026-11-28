// N08-03-ups-state-model — §10.3 S-layer session projection tests.
//
// Proves R-S1 (the projection holds only {projectRef, readonly projection,
// optimistic overlay} and is reconstructible from committed P), R-S3 (a missing
// session key never degrades to a shared bucket) and the ACR-002 stale-write
// basis (`SessionContext` from the observed head).
import { describe, expect, it } from "vitest";

import {
  SessionProjectionError,
  type ProjectSnapshot,
  type SessionProjection,
} from "./contract.js";
import {
  ALLOWED_PROJECTION_FIELDS,
  applyCommittedWrite,
  assertRebuildableFromP,
  assertSessionKey,
  assertTruthFree,
  clearOptimisticOverlay,
  createSessionProjection,
  isStale,
  projectionFieldNames,
  rebuildFromP,
  sessionContextOf,
  setOptimisticOverlay,
} from "./projection.js";

function baseProjection(): SessionProjection {
  return createSessionProjection({
    sessionKey: "session-abc",
    projectRef: { projectId: "proj-1", headRevisionId: "sha256:head-1" },
    readonlyProjection: { shots: [{ id: "proj-1:shot-1", order: 0, durationFrames: 30 }] },
  });
}

const COMMITTED_P: ProjectSnapshot = {
  projectRef: { projectId: "proj-1", headRevisionId: "sha256:head-2" },
  readonlyProjection: {
    shots: [
      { id: "proj-1:shot-1", order: 0, durationFrames: 30 },
      { id: "proj-1:shot-2", order: 1, durationFrames: 45 },
    ],
  },
};

describe("N08-03 §10.3 S layer can be rebuilt from P (R-S1)", () => {
  it("rebuilds a projection (with an overlay) from committed P", () => {
    const withDraft = setOptimisticOverlay(baseProjection(), "durationFrames", 999);
    expect(withDraft.optimisticOverlay).toEqual({ durationFrames: 999 });

    const rebuilt = rebuildFromP(withDraft, COMMITTED_P);
    expect(rebuilt.projectRef).toEqual(COMMITTED_P.projectRef);
    expect(rebuilt.readonlyProjection).toEqual(COMMITTED_P.readonlyProjection);
    expect(rebuilt.optimisticOverlay).toEqual({});
    expect(rebuilt.sessionKey).toBe("session-abc");
  });

  it("assertRebuildableFromP accepts a truth-free projection", () => {
    expect(() => assertRebuildableFromP(baseProjection(), COMMITTED_P)).not.toThrow();
  });

  it("holds only the three allowed R-S1 fields plus the identity key", () => {
    const projection = baseProjection();
    expect([...projectionFieldNames(projection)].sort()).toEqual(
      [...ALLOWED_PROJECTION_FIELDS].sort(),
    );
    expect(() => assertTruthFree(projection)).not.toThrow();
  });

  it("detects a projection that secretly holds an authoritative field", () => {
    const leaked = { ...baseProjection(), renderer: "canvas" } as unknown as SessionProjection;
    expect(() => assertTruthFree(leaked)).toThrow(SessionProjectionError);
  });

  it("clearOptimisticOverlay drops the draft only", () => {
    const cleared = clearOptimisticOverlay(setOptimisticOverlay(baseProjection(), "zoom", 2));
    expect(cleared.optimisticOverlay).toEqual({});
    expect(cleared.projectRef).toEqual(baseProjection().projectRef);
  });
});

describe("N08-03 R-S3 session identity", () => {
  it("rejects missing / reserved session keys", () => {
    for (const key of ["", "   ", "anonymous", "DEFAULT", "Shared"]) {
      expect(() => assertSessionKey(key)).toThrow(SessionProjectionError);
      expect(() =>
        createSessionProjection({
          sessionKey: key,
          projectRef: { projectId: "p", headRevisionId: "h" },
          readonlyProjection: { shots: [] },
        }),
      ).toThrow(SessionProjectionError);
    }
  });

  it("accepts a real session key", () => {
    expect(() => assertSessionKey("session-abc")).not.toThrow();
  });
});

describe("N08-03 ACR-002 stale-write basis", () => {
  it("sessionContextOf exposes the observed {projectId, headRevisionId}", () => {
    expect(sessionContextOf(baseProjection())).toEqual({
      projectId: "proj-1",
      headRevisionId: "sha256:head-1",
    });
  });

  it("isStale detects a head advanced behind the session's back", () => {
    expect(isStale(baseProjection(), "sha256:head-1")).toBe(false);
    expect(isStale(baseProjection(), "sha256:head-2")).toBe(true);
  });

  it("applyCommittedWrite adopts the new head and drops the overlay", () => {
    const draft = setOptimisticOverlay(baseProjection(), "durationFrames", 999);
    const synced = applyCommittedWrite(draft, {
      headRevisionId: "sha256:head-2",
      readonlyProjection: COMMITTED_P.readonlyProjection,
    });
    expect(synced.projectRef).toEqual(COMMITTED_P.projectRef);
    expect(synced.readonlyProjection).toEqual(COMMITTED_P.readonlyProjection);
    expect(synced.optimisticOverlay).toEqual({});
  });
});
