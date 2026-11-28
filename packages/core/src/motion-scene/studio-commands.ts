import { bindShotMedia, listShotMediaBindings } from "@motion/project-store";
import { resolveSceneMedia, sceneMediaSources } from "./media-assets.js";
// ACR-SCENE-STUDIO-001 (ST-06 / ST-07 / ST-08b): Transactional Scene Studio commands.
//
// Owns the single-writer lock + `BEGIN IMMEDIATE ... COMMIT` transactions for human
// Scene Studio reads, edits, guarded field-level undo, and redo so `apps/mcp-server`
// stays a thin adapter (`AI-02`, `ARCHITECTURE.md` §9).
import {
  appendSceneJournalEntry,
  bindShotScene,
  computeContentHash,
  computeRevisionId,
  createCasByteStore,
  getAudioDocumentRef,
  getCaptionTrackRef,
  getProjectHead,
  getRevision,
  insertRevision,
  insertSceneOpReceipt,
  listSceneJournalEntries,
  readSceneAiBase,
  readSceneOpReceipt,
  readSceneShotState,
  readShotSceneBindings,
  upsertProjectHead,
  upsertSceneAiBase,
  upsertSceneShotState,
  type ProjectSnapshot,
  type ProjectStoreConnection,
  type SceneEditJournalRecord,
} from "@motion/project-store";

import { ProjectNotFoundError, ShotNotFoundError } from "../commands/errors.js";
import { insertCapabilityRows } from "../commands/persist-shot.js";
import { readProjectEntity, readShotEntity } from "../commands/read-model.js";
import type { CapabilityInvocationEntity, ShotEntity } from "../commands/types.js";
import {
  StudioError,
  applyOps,
  bumpEpochs,
  diffScene,
  epochKey,
  initialEpochs,
  planUndo,
  type Epochs,
  type JournalEntry,
  type Op,
  type Rec,
} from "../scene-studio/index.js";
import { getCommandLock } from "../serialize-lock.js";
import { carrySceneBindings } from "./carry-forward.js";
import { canonicalizeSceneJson } from "./canonical.js";
import { evaluate } from "./evaluate.js";
import {
  MOTION_SCENE_CAPABILITY_ID,
  MOTION_SCENE_CAPABILITY_VERSION,
  type MotionScene,
  type RenderTree,
  type SceneMarker,
} from "./types.js";
import { validateMotionSceneValue, validateSceneMarker } from "./validate.js";

export interface StudioShotSummary {
  readonly id: string;
  readonly label: string;
  readonly durationFrames: number;
  readonly hasMotionScene: boolean;
}

export interface StudioJournalSummary {
  readonly id: number;
  readonly opId: string;
  readonly actor: "human" | "ai";
  readonly groupId: string;
  readonly baseRevisionId: string;
  readonly resultRevisionId: string;
  readonly overridden: readonly string[];
  readonly undoesOpId: string | null;
  readonly createdAt: string;
}

export interface StudioConflictItem {
  readonly code: string;
  readonly address: string;
  readonly message: string;
}

export interface StudioSceneStateSnapshot {
  readonly ok: true;
  readonly projectId: string;
  readonly headRevisionId: string;
  readonly composition: {
    readonly width: number;
    readonly height: number;
    readonly fps: number;
    readonly durationInFrames: number;
  };
  readonly shots: readonly StudioShotSummary[];
  readonly shotId: string | null;
  readonly shotDurationFrames: number;
  readonly sceneRef: string | null;
  readonly scene: MotionScene | null;
  readonly frame: number;
  readonly renderTree: RenderTree | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly journal: readonly StudioJournalSummary[];
}

export interface StudioSceneMutationOutcome {
  readonly ok: boolean;
  readonly code?: string;
  readonly replayed?: boolean;
  readonly projectId: string;
  readonly shotId: string;
  readonly headRevisionId: string;
  readonly sceneRef: string | null;
  readonly scene: MotionScene | null;
  readonly changedIds: readonly string[];
  readonly appliedCount: number;
  readonly clamped?: boolean;
  readonly conflicts: readonly StudioConflictItem[];
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly journal: readonly StudioJournalSummary[];
}

function shotLabel(shotId: string): string {
  const idx = shotId.lastIndexOf(":");
  return idx === -1 ? shotId : shotId.slice(idx + 1);
}

function extractSceneMarker(shot: ShotEntity): SceneMarker | null {
  const inv = (shot.capability ?? []).find(
    (entry) => entry.capabilityId === MOTION_SCENE_CAPABILITY_ID,
  );
  if (inv === undefined) {
    return null;
  }
  try {
    return validateSceneMarker(inv.params);
  } catch {
    return null;
  }
}

function readBoundScene(
  connection: ProjectStoreConnection,
  casRoot: string,
  projectId: string,
  shotId: string,
  revisionId: string,
  marker: SceneMarker,
): MotionScene | null {
  const rows = readShotSceneBindings(connection, projectId, shotId, revisionId);
  if (!rows.some((row) => row.sceneRef === marker.sceneRef)) {
    return null;
  }
  try {
    const bytes = createCasByteStore(connection, casRoot).readObject(marker.sceneRef);
    return validateMotionSceneValue(JSON.parse(new TextDecoder().decode(bytes)) as unknown).scene;
  } catch {
    return null;
  }
}

function deserializeEpochs(raw: string | null | undefined, fallbackScene: MotionScene): Epochs {
  if (typeof raw === "string" && raw.length > 0) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const map: Epochs = new Map();
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "number" && Number.isInteger(v) && v >= 0) {
            map.set(k, v);
          }
        }
        if (map.size > 0) {
          return map;
        }
      }
    } catch {
      // Fall back to initialEpochs.
    }
  }
  return initialEpochs(fallbackScene);
}

function serializeEpochs(epochs: Epochs): string {
  const out: Record<string, number> = {};
  for (const [k, v] of [...epochs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    out[k] = v;
  }
  return JSON.stringify(out);
}

function parseRedoStack(raw: string | null | undefined): string[] {
  if (typeof raw !== "string" || raw.length === 0) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string" && item.length > 0)
      : [];
  } catch {
    return [];
  }
}

function parseOverridden(raw: string | null): readonly string[] {
  if (raw === null || raw.length === 0) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function isEntryCurrentlyUndone(
  records: readonly SceneEditJournalRecord[],
  targetOpId: string,
  visited: Set<string> = new Set(),
): boolean {
  if (visited.has(targetOpId)) {
    return false;
  }
  visited.add(targetOpId);
  return records.some(
    (entry) =>
      entry.undoesOpId === targetOpId && !isEntryCurrentlyUndone(records, entry.opId, visited),
  );
}

function findLatestUndoableRecord(
  records: readonly SceneEditJournalRecord[],
): SceneEditJournalRecord | undefined {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i]!;
    if (
      rec.actor === "human" &&
      rec.undoesOpId === null &&
      !isEntryCurrentlyUndone(records, rec.opId)
    ) {
      return rec;
    }
  }
  return undefined;
}

function toJournalEntry(record: SceneEditJournalRecord): JournalEntry {
  let recs: readonly Rec[] = [];
  let epochs: Record<string, number> = {};
  try {
    const parsed = JSON.parse(record.recsJson) as unknown;
    if (Array.isArray(parsed)) {
      recs = parsed as Rec[];
    }
  } catch {
    recs = [];
  }
  try {
    const parsed = JSON.parse(record.epochsJson) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      epochs = parsed as Record<string, number>;
    }
  } catch {
    epochs = {};
  }
  const overridden = parseOverridden(record.overriddenJson);
  return {
    opId: record.opId,
    actor: record.actor,
    groupId: record.groupId,
    revisionBefore: 0,
    revisionAfter: 1,
    recs,
    epochs,
    ...(record.undoesOpId !== null ? { undoes: record.undoesOpId } : {}),
    ...(overridden.length > 0 ? { overridden } : {}),
  };
}

function projectJournalSummaries(
  records: readonly SceneEditJournalRecord[],
): readonly StudioJournalSummary[] {
  return records.map((rec) => ({
    id: rec.seq,
    opId: rec.opId,
    actor: rec.actor === "ai" ? "ai" : "human",
    groupId: rec.groupId,
    baseRevisionId: rec.baseRevisionId,
    resultRevisionId: rec.resultRevisionId,
    overridden: parseOverridden(rec.overriddenJson),
    undoesOpId: rec.undoesOpId,
    createdAt: rec.createdAt,
  }));
}

function buildStarterMotionScene(options: {
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  readonly durationFrames: number;
}): MotionScene {
  const cx = Math.round(options.width * 0.25);
  const cy = Math.round(options.height * 0.28);
  const cardW = Math.max(40, Math.round(options.width * 0.5));
  const cardH = Math.max(30, Math.round(options.height * 0.36));
  const fontSize = Math.max(16, Math.round(Math.min(options.width, options.height) * 0.08));
  return {
    sceneVersion: "1",
    fps: options.fps,
    nextLayerSeq: 3,
    compositions: {
      main: {
        width: options.width,
        height: options.height,
        durationFrames: options.durationFrames,
        layers: [
          {
            layerId: "l1",
            kind: "shape",
            inFrame: 0,
            outFrame: options.durationFrames,
            transform: {
              position: { kind: "static", value: [cx, cy] },
              scale: { kind: "static", value: [1, 1] },
              rotation: { kind: "static", value: 0 },
              anchor: { kind: "static", value: [0, 0] },
              opacity: { kind: "static", value: 0.92 },
            },
            effects: [],
            source: {
              shape: "rect",
              w: cardW,
              h: cardH,
              fill: "#1e293b",
              stroke: "#38bdf8",
              strokeWidth: 2,
              radius: 12,
            },
          },
          {
            layerId: "l2",
            kind: "text",
            inFrame: 0,
            outFrame: options.durationFrames,
            transform: {
              position: {
                kind: "static",
                value: [cx + Math.round(cardW * 0.12), cy + Math.round(cardH * 0.58)],
              },
              scale: { kind: "static", value: [1, 1] },
              rotation: { kind: "static", value: 0 },
              anchor: { kind: "static", value: [0, 0] },
              opacity: { kind: "static", value: 1 },
            },
            effects: [],
            source: {
              text: "Motion Scene",
              fontSize,
              fill: "#f8fafc",
              fontFamily: "Arial",
            },
          },
        ],
      },
    },
  };
}

function collectChangedLayerIds(recs: readonly Rec[]): readonly string[] {
  const seen = new Set<string>();
  for (const rec of recs) {
    if ("layerId" in rec) {
      seen.add(rec.layerId);
    }
  }
  return [...seen];
}

function buildShotMutationSnapshot(
  connection: ProjectStoreConnection,
  casRoot: string,
  projectId: string,
  shotId: string,
): {
  readonly headRevisionId: string;
  readonly sceneRef: string | null;
  readonly scene: MotionScene | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly journal: readonly StudioJournalSummary[];
} {
  const head = getProjectHead(connection, projectId);
  const headRevisionId = head?.revisionId ?? "";
  const shot = readShotEntity(connection, shotId);
  const marker = shot !== null ? extractSceneMarker(shot) : null;
  const scene =
    marker !== null && headRevisionId.length > 0
      ? readBoundScene(connection, casRoot, projectId, shotId, headRevisionId, marker)
      : null;
  const journalRecords = listSceneJournalEntries(connection, projectId, shotId);
  const shotState = readSceneShotState(connection, projectId, shotId);
  const redoStack = parseRedoStack(shotState?.redoStackJson);
  return {
    headRevisionId,
    sceneRef: marker?.sceneRef ?? null,
    scene,
    canUndo: findLatestUndoableRecord(journalRecords) !== undefined,
    canRedo: redoStack.some((undoOpId) =>
      journalRecords.some(
        (r) => r.opId === undoOpId && !isEntryCurrentlyUndone(journalRecords, r.opId),
      ),
    ),
    journal: projectJournalSummaries(journalRecords),
  };
}

function commitSceneMarkerInTransaction(
  connection: ProjectStoreConnection,
  options: {
    readonly projectId: string;
    readonly shot: ShotEntity;
    readonly currentHeadRevisionId: string;
    readonly marker: SceneMarker;
    readonly scene: MotionScene;
  },
): string {
  const existing = options.shot.capability ?? [];
  const existingIdx = existing.findIndex((inv) => inv.capabilityId === MOTION_SCENE_CAPABILITY_ID);
  const markerInvocation: CapabilityInvocationEntity = {
    capabilityId: MOTION_SCENE_CAPABILITY_ID,
    version: MOTION_SCENE_CAPABILITY_VERSION,
    params: options.marker as unknown as Record<string, unknown>,
  };
  const nextCapabilities: readonly CapabilityInvocationEntity[] =
    existingIdx >= 0
      ? existing.map((inv, idx) => (idx === existingIdx ? markerInvocation : inv))
      : [...existing, markerInvocation];

  connection.db
    .prepare("DELETE FROM capability_invocations WHERE shot_id = ?")
    .run(options.shot.id);
  insertCapabilityRows(connection, options.shot.id, nextCapabilities);

  const updatedProject = readProjectEntity(connection, options.projectId);
  if (updatedProject === null) {
    throw new ProjectNotFoundError("commitRevisionIfHead", options.projectId);
  }

  let audioRef: string | null = null;
  let captionRef: string | null = null;
  try {
    audioRef = getAudioDocumentRef(connection, options.projectId, options.currentHeadRevisionId);
    captionRef = getCaptionTrackRef(connection, options.projectId, options.currentHeadRevisionId);
  } catch {
    audioRef = null;
    captionRef = null;
  }

  const candidateRevisionId = computeRevisionId(
    updatedProject as unknown as ProjectSnapshot,
    audioRef,
    captionRef,
  );
  const existingRevision = getRevision(connection, candidateRevisionId);
  if (existingRevision !== null) {
    upsertProjectHead(connection, {
      projectId: options.projectId,
      revisionId: candidateRevisionId,
    });
  } else {
    insertRevision(connection, {
      projectId: options.projectId,
      snapshot: updatedProject as unknown as ProjectSnapshot,
      parentRevisionId: options.currentHeadRevisionId,
      audioDocumentRef: audioRef,
      captionTrackRef: captionRef,
    });
  }

  carrySceneBindings(
    connection,
    options.projectId,
    options.currentHeadRevisionId,
    candidateRevisionId,
    updatedProject,
  );
  bindShotScene(connection, {
    projectId: options.projectId,
    shotId: options.shot.id,
    revisionId: candidateRevisionId,
    sceneRef: options.marker.sceneRef,
    sceneVersion: options.marker.sceneVersion,
    sceneBytes: options.marker.sceneBytes,
  });

  const bound = new Set(
    listShotMediaBindings(connection, options.shot.id, {
      projectId: options.projectId,
      revisionId: candidateRevisionId,
    }).map((row) => row.assetRef),
  );
  for (const { sourceRef } of sceneMediaSources(options.scene)) {
    if (!bound.has(sourceRef)) {
      bindShotMedia(connection, {
        projectId: options.projectId,
        shotId: options.shot.id,
        revisionId: candidateRevisionId,
        assetRef: sourceRef,
      });
      bound.add(sourceRef);
    }
  }
  return candidateRevisionId;
}

/**
 * Read the live Studio state (`ui/scene-get`) under the project serialize lock.
 */
export async function readStudioSceneState(
  connection: ProjectStoreConnection,
  input: {
    readonly projectId: string;
    readonly casRoot: string;
    readonly shotId?: string;
    readonly compositionId?: string;
    readonly frame?: number;
  },
): Promise<StudioSceneStateSnapshot> {
  return getCommandLock(connection).runExclusive(() => {
    const project = readProjectEntity(connection, input.projectId);
    if (project === null) {
      throw new ProjectNotFoundError("listShots", input.projectId);
    }
    const head = getProjectHead(connection, input.projectId);
    const headRevisionId = head?.revisionId ?? "";
    const shotSummaries: StudioShotSummary[] = project.shots.map((shot) => ({
      id: shot.id,
      label: shotLabel(shot.id),
      durationFrames: shot.time.durationInFrames,
      hasMotionScene: extractSceneMarker(shot) !== null,
    }));

    let activeShot: ShotEntity | null = null;
    if (input.shotId !== undefined) {
      const found = project.shots.find((candidate) => candidate.id === input.shotId);
      if (found === undefined) {
        throw new ShotNotFoundError("listShots", input.shotId);
      }
      activeShot = found;
    } else {
      activeShot =
        project.shots.find((candidate) => extractSceneMarker(candidate) !== null) ??
        project.shots[0] ??
        null;
    }

    if (activeShot === null) {
      return {
        ok: true,
        projectId: input.projectId,
        headRevisionId,
        composition: {
          width: project.composition.width,
          height: project.composition.height,
          fps: project.composition.fps,
          durationInFrames: project.composition.durationInFrames,
        },
        shots: shotSummaries,
        shotId: null,
        shotDurationFrames: project.composition.durationInFrames,
        sceneRef: null,
        scene: null,
        frame: 0,
        renderTree: null,
        canUndo: false,
        canRedo: false,
        journal: [],
      };
    }

    const marker = extractSceneMarker(activeShot);
    const scene =
      marker !== null && headRevisionId.length > 0
        ? readBoundScene(
            connection,
            input.casRoot,
            input.projectId,
            activeShot.id,
            headRevisionId,
            marker,
          )
        : null;
    const maxFrame = Math.max(0, activeShot.time.durationInFrames - 1);
    const clampedFrame = Math.min(maxFrame, Math.max(0, Math.floor(input.frame ?? 0)));
    const compId = input.compositionId ?? "main";
    let renderTree: RenderTree | null = null;
    if (scene !== null && Object.prototype.hasOwnProperty.call(scene.compositions, compId)) {
      renderTree = evaluate(scene, compId, clampedFrame);
    }

    const journalRecords = listSceneJournalEntries(connection, input.projectId, activeShot.id);
    const shotState = readSceneShotState(connection, input.projectId, activeShot.id);
    const redoStack = parseRedoStack(shotState?.redoStackJson);

    return {
      ok: true,
      projectId: input.projectId,
      headRevisionId,
      composition: {
        width: project.composition.width,
        height: project.composition.height,
        fps: project.composition.fps,
        durationInFrames: project.composition.durationInFrames,
      },
      shots: shotSummaries,
      shotId: activeShot.id,
      shotDurationFrames: activeShot.time.durationInFrames,
      sceneRef: marker?.sceneRef ?? null,
      scene,
      frame: clampedFrame,
      renderTree,
      canUndo: findLatestUndoableRecord(journalRecords) !== undefined,
      canRedo: redoStack.some((undoOpId) =>
        journalRecords.some(
          (r) => r.opId === undoOpId && !isEntryCurrentlyUndone(journalRecords, r.opId),
        ),
      ),
      journal: projectJournalSummaries(journalRecords),
    };
  });
}

/**
 * Execute an atomic human Scene Studio edit (`ui/scene-edit`) under `BEGIN IMMEDIATE`.
 */
export async function executeStudioSceneEdit(
  connection: ProjectStoreConnection,
  input: {
    readonly projectId: string;
    readonly casRoot: string;
    readonly shotId: string;
    readonly compositionId?: string;
    readonly expectedRevision: string;
    readonly opId: string;
    readonly groupId?: string;
    readonly ops: readonly unknown[];
    readonly initStarter?: boolean;
    /** Test-only failure injection hook before COMMIT (`ST-15` failure rollback verification). */
    readonly injectBeforeCommit?: () => void;
  },
): Promise<StudioSceneMutationOutcome> {
  return getCommandLock(connection).runExclusive(() => {
    const compId = input.compositionId ?? "main";
    let payloadHash: string;
    try {
      const canonicalPayload = canonicalizeSceneJson({
        kind: "scene-edit",
        shotId: input.shotId,
        compositionId: compId,
        initStarter: input.initStarter === true,
        ops: input.ops,
      });
      payloadHash = computeContentHash(new TextEncoder().encode(canonicalPayload));
    } catch (error) {
      const snap = buildShotMutationSnapshot(
        connection,
        input.casRoot,
        input.projectId,
        input.shotId,
      );
      return {
        ok: false,
        code: "INVALID_OP_PAYLOAD",
        projectId: input.projectId,
        shotId: input.shotId,
        ...snap,
        changedIds: [],
        appliedCount: 0,
        conflicts: [
          {
            code: "bad-op",
            address: "$",
            message: error instanceof Error ? error.message : String(error),
          },
        ],
      };
    }

    const existingReceipt = readSceneOpReceipt(connection, input.projectId, input.opId);
    if (existingReceipt !== null) {
      if (existingReceipt.payloadHash === payloadHash) {
        const parsed = JSON.parse(existingReceipt.responseJson) as StudioSceneMutationOutcome;
        return { ...parsed, replayed: true };
      }
      const snap = buildShotMutationSnapshot(
        connection,
        input.casRoot,
        input.projectId,
        input.shotId,
      );
      return {
        ok: false,
        code: "OP_ID_REUSED",
        projectId: input.projectId,
        shotId: input.shotId,
        ...snap,
        changedIds: [],
        appliedCount: 0,
        conflicts: [
          {
            code: "op-id-reused",
            address: input.opId,
            message: "this opId was already committed with a different payload",
          },
        ],
      };
    }

    connection.db.exec("BEGIN IMMEDIATE");
    try {
      const project = readProjectEntity(connection, input.projectId);
      if (project === null) {
        throw new ProjectNotFoundError("updateShot", input.projectId);
      }
      const head = getProjectHead(connection, input.projectId);
      const actualHead = head?.revisionId ?? "";
      if (actualHead !== input.expectedRevision) {
        connection.db.exec("ROLLBACK");
        const snap = buildShotMutationSnapshot(
          connection,
          input.casRoot,
          input.projectId,
          input.shotId,
        );
        return {
          ok: false,
          code: "REVISION_CONFLICT",
          projectId: input.projectId,
          shotId: input.shotId,
          ...snap,
          changedIds: [],
          appliedCount: 0,
          conflicts: [
            {
              code: "stale-revision",
              address: "$",
              message: `expected head ${input.expectedRevision}, actual head is ${actualHead}`,
            },
          ],
        };
      }

      const shot = readShotEntity(connection, input.shotId);
      if (shot === null || !project.shots.some((s) => s.id === input.shotId)) {
        throw new ShotNotFoundError("updateShot", input.shotId);
      }

      const existingMarker = extractSceneMarker(shot);
      let baseScene: MotionScene | null = null;
      let isStarterInit = false;
      if (existingMarker !== null) {
        baseScene = readBoundScene(
          connection,
          input.casRoot,
          input.projectId,
          shot.id,
          actualHead,
          existingMarker,
        );
        if (baseScene === null) {
          connection.db.exec("ROLLBACK");
          const snap = buildShotMutationSnapshot(
            connection,
            input.casRoot,
            input.projectId,
            input.shotId,
          );
          return {
            ok: false,
            code: "SCENE_BINDING_UNREADABLE",
            projectId: input.projectId,
            shotId: input.shotId,
            ...snap,
            changedIds: [],
            appliedCount: 0,
            conflicts: [
              {
                code: "target-gone",
                address: shot.id,
                message: `shot ${shot.id} has an unreadable Scene binding at ${actualHead}`,
              },
            ],
          };
        }
      } else if (input.initStarter === true) {
        baseScene = buildStarterMotionScene({
          fps: project.composition.fps,
          width: project.composition.width,
          height: project.composition.height,
          durationFrames: shot.time.durationInFrames,
        });
        isStarterInit = true;
      } else {
        connection.db.exec("ROLLBACK");
        const snap = buildShotMutationSnapshot(
          connection,
          input.casRoot,
          input.projectId,
          input.shotId,
        );
        return {
          ok: false,
          code: "NO_MOTION_SCENE",
          projectId: input.projectId,
          shotId: input.shotId,
          ...snap,
          changedIds: [],
          appliedCount: 0,
          conflicts: [
            {
              code: "target-gone",
              address: shot.id,
              message: `shot ${shot.id} carries no motion.scene yet`,
            },
          ],
        };
      }

      let applied;
      try {
        applied = applyOps(baseScene, input.ops as readonly Op[]);
      } catch (error) {
        connection.db.exec("ROLLBACK");
        const snap = buildShotMutationSnapshot(
          connection,
          input.casRoot,
          input.projectId,
          input.shotId,
        );
        const code = error instanceof StudioError ? error.code : "INVALID_SCENE_EDIT";
        const path = error instanceof StudioError ? error.path : "$";
        return {
          ok: false,
          code,
          projectId: input.projectId,
          shotId: input.shotId,
          ...snap,
          changedIds: [],
          appliedCount: 0,
          conflicts: [
            {
              code,
              address: path,
              message: error instanceof Error ? error.message : String(error),
            },
          ],
        };
      }

      const main = applied.scene.compositions.main;
      if (
        applied.scene.fps !== project.composition.fps ||
        main === undefined ||
        main.width !== project.composition.width ||
        main.height !== project.composition.height ||
        main.durationFrames !== shot.time.durationInFrames
      ) {
        connection.db.exec("ROLLBACK");
        const snap = buildShotMutationSnapshot(
          connection,
          input.casRoot,
          input.projectId,
          input.shotId,
        );
        return {
          ok: false,
          code: "SCENE_COMPOSITION_MISMATCH",
          projectId: input.projectId,
          shotId: input.shotId,
          ...snap,
          changedIds: [],
          appliedCount: 0,
          conflicts: [
            {
              code: "invariant",
              address: "main",
              message:
                "Scene fps, dimensions, and durationFrames must match the shot and project composition",
            },
          ],
        };
      }

      if (!isStarterInit && applied.recs.length === 0) {
        connection.db.exec("ROLLBACK");
        const snap = buildShotMutationSnapshot(
          connection,
          input.casRoot,
          input.projectId,
          input.shotId,
        );
        return {
          ok: true,
          projectId: input.projectId,
          shotId: input.shotId,
          ...snap,
          changedIds: [],
          appliedCount: 0,
          clamped: applied.clamped,
          conflicts: [],
        };
      }

      const sceneBytes = new TextEncoder().encode(applied.canonicalBytes);
      resolveSceneMedia(connection, input.casRoot, input.projectId, applied.scene);
      createCasByteStore(connection, input.casRoot).putObject(sceneBytes);
      const sceneRef = computeContentHash(sceneBytes);
      const marker: SceneMarker = {
        kind: "scene-ref",
        sceneRef,
        sceneBytes: sceneBytes.byteLength,
        sceneVersion: "1",
      };

      const nextRevisionId = commitSceneMarkerInTransaction(connection, {
        projectId: input.projectId,
        shot,
        currentHeadRevisionId: actualHead,
        marker,
        scene: applied.scene,
      });

      const existingState = readSceneShotState(connection, input.projectId, shot.id);
      const epochs = deserializeEpochs(existingState?.epochsJson, baseScene);
      const diff = isStarterInit
        ? { recs: applied.recs, presenceTransitions: [] }
        : diffScene(baseScene, applied.scene);
      bumpEpochs(epochs, diff.presenceTransitions);

      const recordedRecs: readonly Rec[] = isStarterInit
        ? (applied.scene.compositions.main?.layers ?? []).map((layer, idx, list) => ({
            r: "layer.add" as const,
            comp: "main",
            layerId: layer.layerId,
            layer,
            afterId: idx === 0 ? null : list[idx - 1]!.layerId,
          }))
        : applied.recs;

      const touchedEpochs: Record<string, number> = {};
      for (const rec of recordedRecs) {
        if ("layerId" in rec) {
          const k = epochKey(rec.comp, rec.layerId);
          touchedEpochs[k] = epochs.get(k) ?? 1;
        }
      }

      const nowIso = new Date().toISOString();
      upsertSceneShotState(connection, {
        projectId: input.projectId,
        shotId: shot.id,
        epochsJson: serializeEpochs(epochs),
        redoStackJson: "[]",
        updatedAt: nowIso,
      });

      if (isStarterInit && readSceneAiBase(connection, input.projectId, shot.id) === null) {
        upsertSceneAiBase(connection, {
          projectId: input.projectId,
          shotId: shot.id,
          revisionId: nextRevisionId,
          sceneRef,
          updatedAt: nowIso,
        });
      }

      appendSceneJournalEntry(connection, {
        projectId: input.projectId,
        shotId: shot.id,
        compositionId: compId,
        opId: input.opId,
        actor: "human",
        groupId: input.groupId ?? input.opId,
        baseRevisionId: actualHead,
        resultRevisionId: nextRevisionId,
        recsJson: JSON.stringify(recordedRecs),
        epochsJson: JSON.stringify(touchedEpochs),
        createdAt: nowIso,
      });

      input.injectBeforeCommit?.();

      const postSnap = buildShotMutationSnapshot(
        connection,
        input.casRoot,
        input.projectId,
        shot.id,
      );
      const response: StudioSceneMutationOutcome = {
        ok: true,
        projectId: input.projectId,
        shotId: shot.id,
        ...postSnap,
        changedIds: collectChangedLayerIds(recordedRecs),
        appliedCount: recordedRecs.length,
        clamped: applied.clamped,
        conflicts: [],
      };
      insertSceneOpReceipt(connection, {
        projectId: input.projectId,
        opId: input.opId,
        payloadHash,
        responseJson: JSON.stringify(response),
        createdAt: nowIso,
      });

      connection.db.exec("COMMIT");
      return response;
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
  });
}

/**
 * Execute guarded field-level human Undo (`ui/scene-undo`) or Redo (`ui/scene-redo`).
 */
function executeStudioHistoryStep(
  connection: ProjectStoreConnection,
  mode: "undo" | "redo",
  input: {
    readonly projectId: string;
    readonly casRoot: string;
    readonly shotId: string;
    readonly expectedRevision?: string;
    readonly opId: string;
    readonly targetOpId?: string;
    readonly injectBeforeCommit?: () => void;
  },
): StudioSceneMutationOutcome {
  const payloadSeed = canonicalizeSceneJson({
    kind: mode,
    shotId: input.shotId,
    targetOpId: input.targetOpId ?? null,
  });
  const payloadHash = computeContentHash(new TextEncoder().encode(payloadSeed));

  const existingReceipt = readSceneOpReceipt(connection, input.projectId, input.opId);
  if (existingReceipt !== null) {
    if (existingReceipt.payloadHash === payloadHash) {
      const parsed = JSON.parse(existingReceipt.responseJson) as StudioSceneMutationOutcome;
      return { ...parsed, replayed: true };
    }
    const snap = buildShotMutationSnapshot(
      connection,
      input.casRoot,
      input.projectId,
      input.shotId,
    );
    return {
      ok: false,
      code: "OP_ID_REUSED",
      projectId: input.projectId,
      shotId: input.shotId,
      ...snap,
      changedIds: [],
      appliedCount: 0,
      conflicts: [
        {
          code: "op-id-reused",
          address: input.opId,
          message: "this opId was already committed with a different payload",
        },
      ],
    };
  }

  connection.db.exec("BEGIN IMMEDIATE");
  try {
    const project = readProjectEntity(connection, input.projectId);
    if (project === null) {
      throw new ProjectNotFoundError("updateShot", input.projectId);
    }
    const head = getProjectHead(connection, input.projectId);
    const actualHead = head?.revisionId ?? "";
    if (input.expectedRevision !== undefined && actualHead !== input.expectedRevision) {
      connection.db.exec("ROLLBACK");
      const snap = buildShotMutationSnapshot(
        connection,
        input.casRoot,
        input.projectId,
        input.shotId,
      );
      return {
        ok: false,
        code: "REVISION_CONFLICT",
        projectId: input.projectId,
        shotId: input.shotId,
        ...snap,
        changedIds: [],
        appliedCount: 0,
        conflicts: [
          {
            code: "stale-revision",
            address: "$",
            message: `expected head ${input.expectedRevision}, actual head is ${actualHead}`,
          },
        ],
      };
    }

    const shot = readShotEntity(connection, input.shotId);
    if (shot === null || !project.shots.some((s) => s.id === input.shotId)) {
      throw new ShotNotFoundError("updateShot", input.shotId);
    }

    const marker = extractSceneMarker(shot);
    const currentScene =
      marker !== null && actualHead.length > 0
        ? readBoundScene(connection, input.casRoot, input.projectId, shot.id, actualHead, marker)
        : null;
    if (currentScene === null) {
      connection.db.exec("ROLLBACK");
      const snap = buildShotMutationSnapshot(
        connection,
        input.casRoot,
        input.projectId,
        input.shotId,
      );
      return {
        ok: false,
        code: "NO_MOTION_SCENE",
        projectId: input.projectId,
        shotId: input.shotId,
        ...snap,
        changedIds: [],
        appliedCount: 0,
        conflicts: [
          {
            code: "target-gone",
            address: shot.id,
            message: `shot ${shot.id} has no readable motion.scene at ${actualHead}`,
          },
        ],
      };
    }

    const journalRecords = listSceneJournalEntries(connection, input.projectId, shot.id);
    const existingState = readSceneShotState(connection, input.projectId, shot.id);
    const redoStack = parseRedoStack(existingState?.redoStackJson);

    let targetRecord: SceneEditJournalRecord | undefined;
    if (mode === "undo") {
      targetRecord =
        input.targetOpId === undefined
          ? findLatestUndoableRecord(journalRecords)
          : journalRecords.find((r) => r.opId === input.targetOpId);
      if (targetRecord === undefined) {
        connection.db.exec("ROLLBACK");
        const snap = buildShotMutationSnapshot(
          connection,
          input.casRoot,
          input.projectId,
          input.shotId,
        );
        return {
          ok: false,
          code: "not-found",
          projectId: input.projectId,
          shotId: input.shotId,
          ...snap,
          changedIds: [],
          appliedCount: 0,
          conflicts: [],
        };
      }
      if (isEntryCurrentlyUndone(journalRecords, targetRecord.opId)) {
        connection.db.exec("ROLLBACK");
        const snap = buildShotMutationSnapshot(
          connection,
          input.casRoot,
          input.projectId,
          input.shotId,
        );
        return {
          ok: false,
          code: "already-undone",
          projectId: input.projectId,
          shotId: input.shotId,
          ...snap,
          changedIds: [],
          appliedCount: 0,
          conflicts: [
            {
              code: "already-undone",
              address: targetRecord.opId,
              message: "this entry is already undone",
            },
          ],
        };
      }
    } else {
      const topUndoOpId = redoStack[redoStack.length - 1];
      targetRecord =
        topUndoOpId === undefined ? undefined : journalRecords.find((r) => r.opId === topUndoOpId);
      if (targetRecord === undefined) {
        connection.db.exec("ROLLBACK");
        const snap = buildShotMutationSnapshot(
          connection,
          input.casRoot,
          input.projectId,
          input.shotId,
        );
        return {
          ok: false,
          code: "not-found",
          projectId: input.projectId,
          shotId: input.shotId,
          ...snap,
          changedIds: [],
          appliedCount: 0,
          conflicts: [],
        };
      }
    }

    const epochs = deserializeEpochs(existingState?.epochsJson, currentScene);
    const targetEntry = toJournalEntry(targetRecord);
    const plan = planUndo(targetEntry, currentScene, epochs);
    if (plan.recs.length === 0) {
      connection.db.exec("ROLLBACK");
      const snap = buildShotMutationSnapshot(
        connection,
        input.casRoot,
        input.projectId,
        input.shotId,
      );
      return {
        ok: false,
        code: "undo-blocked",
        projectId: input.projectId,
        shotId: input.shotId,
        ...snap,
        changedIds: [],
        appliedCount: 0,
        conflicts: plan.conflicts.map((c) => ({
          code: c.code,
          address: c.address,
          message: c.message,
        })),
      };
    }

    let applied;
    try {
      applied = applyOps(currentScene, plan.recs, { strict: true });
    } catch (error) {
      connection.db.exec("ROLLBACK");
      const snap = buildShotMutationSnapshot(
        connection,
        input.casRoot,
        input.projectId,
        input.shotId,
      );
      return {
        ok: false,
        code: "undo-blocked",
        projectId: input.projectId,
        shotId: input.shotId,
        ...snap,
        changedIds: [],
        appliedCount: 0,
        conflicts: [
          ...plan.conflicts.map((c) => ({ code: c.code, address: c.address, message: c.message })),
          {
            code: "invariant",
            address: "$",
            message: error instanceof Error ? error.message : String(error),
          },
        ],
      };
    }

    const sceneBytes = new TextEncoder().encode(applied.canonicalBytes);
    createCasByteStore(connection, input.casRoot).putObject(sceneBytes);
    const sceneRef = computeContentHash(sceneBytes);
    const nextMarker: SceneMarker = {
      kind: "scene-ref",
      sceneRef,
      sceneBytes: sceneBytes.byteLength,
      sceneVersion: "1",
    };

    const nextRevisionId = commitSceneMarkerInTransaction(connection, {
      projectId: input.projectId,
      shot,
      currentHeadRevisionId: actualHead,
      marker: nextMarker,
      scene: applied.scene,
    });

    const diff = diffScene(currentScene, applied.scene);
    bumpEpochs(epochs, diff.presenceTransitions);
    const touchedEpochs: Record<string, number> = {};
    for (const rec of applied.recs) {
      if ("layerId" in rec) {
        const k = epochKey(rec.comp, rec.layerId);
        touchedEpochs[k] = epochs.get(k) ?? 1;
      }
    }

    const nextRedoStack = mode === "undo" ? [...redoStack, input.opId] : redoStack.slice(0, -1);
    const nowIso = new Date().toISOString();
    upsertSceneShotState(connection, {
      projectId: input.projectId,
      shotId: shot.id,
      epochsJson: serializeEpochs(epochs),
      redoStackJson: JSON.stringify(nextRedoStack),
      updatedAt: nowIso,
    });

    appendSceneJournalEntry(connection, {
      projectId: input.projectId,
      shotId: shot.id,
      compositionId: targetRecord.compositionId,
      opId: input.opId,
      actor: "human",
      groupId: input.opId,
      baseRevisionId: actualHead,
      resultRevisionId: nextRevisionId,
      recsJson: JSON.stringify(applied.recs),
      epochsJson: JSON.stringify(touchedEpochs),
      undoesOpId: targetRecord.opId,
      createdAt: nowIso,
    });

    input.injectBeforeCommit?.();

    const postSnap = buildShotMutationSnapshot(connection, input.casRoot, input.projectId, shot.id);
    const response: StudioSceneMutationOutcome = {
      ok: true,
      projectId: input.projectId,
      shotId: shot.id,
      ...postSnap,
      changedIds: collectChangedLayerIds(applied.recs),
      appliedCount: applied.recs.length,
      conflicts: plan.conflicts.map((c) => ({
        code: c.code,
        address: c.address,
        message: c.message,
      })),
    };
    insertSceneOpReceipt(connection, {
      projectId: input.projectId,
      opId: input.opId,
      payloadHash,
      responseJson: JSON.stringify(response),
      createdAt: nowIso,
    });

    connection.db.exec("COMMIT");
    return response;
  } catch (error) {
    connection.db.exec("ROLLBACK");
    throw error;
  }
}

export async function executeStudioSceneUndo(
  connection: ProjectStoreConnection,
  input: {
    readonly projectId: string;
    readonly casRoot: string;
    readonly shotId: string;
    readonly expectedRevision?: string;
    readonly opId: string;
    readonly targetOpId?: string;
    readonly injectBeforeCommit?: () => void;
  },
): Promise<StudioSceneMutationOutcome> {
  return getCommandLock(connection).runExclusive(() =>
    executeStudioHistoryStep(connection, "undo", input),
  );
}

export async function executeStudioSceneRedo(
  connection: ProjectStoreConnection,
  input: {
    readonly projectId: string;
    readonly casRoot: string;
    readonly shotId: string;
    readonly expectedRevision?: string;
    readonly opId: string;
    readonly injectBeforeCommit?: () => void;
  },
): Promise<StudioSceneMutationOutcome> {
  return getCommandLock(connection).runExclusive(() =>
    executeStudioHistoryStep(connection, "redo", input),
  );
}
