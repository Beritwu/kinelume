// ACR-SCENE-STUDIO-001 (ST-08b): App-only Scene Studio operation adapter.
import {
  ProjectNotFoundError,
  ShotNotFoundError,
  executeStudioSceneEdit,
  executeStudioSceneRedo,
  executeStudioSceneUndo,
  readStudioSceneState,
  resolveSceneMedia,
  type PreviewOutcome,
} from "@motion/core";
import {
  WorkbenchOperationError,
  parseSceneEditRequest,
  parseSceneFrameRequest,
  parseSceneGetRequest,
  parseSceneRedoRequest,
  parseSceneUndoRequest,
  type SceneFrameResult,
  type SceneGetResult,
  type SceneMutationResult,
  type WorkbenchPreviewProjection,
} from "@motion/mcp-app";

import type { WorkbenchOperationsDeps } from "./contract.js";

function requireWorkspaceProject(requested: string, workspace: string): void {
  if (requested !== workspace) {
    throw new WorkbenchOperationError(
      "invalid-request",
      `the Workbench is scoped to project ${JSON.stringify(workspace)}; ` +
        `refusing ${JSON.stringify(requested)} (AI-02)`,
    );
  }
}

function requireSceneCasRoot(deps: WorkbenchOperationsDeps): string {
  if (deps.sceneCasRoot === undefined || deps.sceneCasRoot.length === 0) {
    throw new WorkbenchOperationError(
      "capability-not-found",
      "this server has no motion.scene CAS host configured",
    );
  }
  return deps.sceneCasRoot;
}

function mapStudioError(error: unknown): never {
  if (error instanceof WorkbenchOperationError) {
    throw error;
  }
  if (error instanceof ProjectNotFoundError || error instanceof ShotNotFoundError) {
    throw new WorkbenchOperationError("invalid-request", error.message);
  }
  throw new WorkbenchOperationError(
    "operation-failed",
    error instanceof Error ? error.message : String(error),
  );
}

export function createSceneStudioHandlers(deps: WorkbenchOperationsDeps): {
  readonly sceneGet: (params: unknown) => Promise<SceneGetResult>;
  readonly sceneEdit: (params: unknown) => Promise<SceneMutationResult>;
  readonly sceneUndo: (params: unknown) => Promise<SceneMutationResult>;
  readonly sceneRedo: (params: unknown) => Promise<SceneMutationResult>;
  readonly sceneFrame: (params: unknown) => Promise<SceneFrameResult>;
} {
  return {
    async sceneGet(params: unknown): Promise<SceneGetResult> {
      const req = parseSceneGetRequest(params);
      requireWorkspaceProject(req.projectId, deps.projectId);
      const casRoot = requireSceneCasRoot(deps);
      try {
        const snapshot = await readStudioSceneState(deps.connection, {
          projectId: req.projectId,
          casRoot,
          ...(req.shotId !== undefined ? { shotId: req.shotId } : {}),
          ...(req.compositionId !== undefined ? { compositionId: req.compositionId } : {}),
          ...(req.frame !== undefined ? { frame: req.frame } : {}),
        });
        return {
          ...snapshot,
          ...(snapshot.scene === null
            ? {}
            : {
                mediaAssets: resolveSceneMedia(
                  deps.connection,
                  casRoot,
                  req.projectId,
                  snapshot.scene,
                ),
              }),
        };
      } catch (error) {
        mapStudioError(error);
      }
    },

    async sceneEdit(params: unknown): Promise<SceneMutationResult> {
      const req = parseSceneEditRequest(params);
      requireWorkspaceProject(req.projectId, deps.projectId);
      const casRoot = requireSceneCasRoot(deps);
      try {
        return await executeStudioSceneEdit(deps.connection, {
          projectId: req.projectId,
          casRoot,
          shotId: req.shotId,
          ...(req.compositionId !== undefined ? { compositionId: req.compositionId } : {}),
          expectedRevision: req.expectedRevision,
          opId: req.opId,
          ...(req.groupId !== undefined ? { groupId: req.groupId } : {}),
          ops: req.ops,
          ...(req.initStarter !== undefined ? { initStarter: req.initStarter } : {}),
        });
      } catch (error) {
        mapStudioError(error);
      }
    },

    async sceneUndo(params: unknown): Promise<SceneMutationResult> {
      const req = parseSceneUndoRequest(params);
      requireWorkspaceProject(req.projectId, deps.projectId);
      const casRoot = requireSceneCasRoot(deps);
      try {
        return await executeStudioSceneUndo(deps.connection, {
          projectId: req.projectId,
          casRoot,
          shotId: req.shotId,
          ...(req.expectedRevision !== undefined ? { expectedRevision: req.expectedRevision } : {}),
          opId: req.opId,
          ...(req.targetOpId !== undefined ? { targetOpId: req.targetOpId } : {}),
        });
      } catch (error) {
        mapStudioError(error);
      }
    },

    async sceneRedo(params: unknown): Promise<SceneMutationResult> {
      const req = parseSceneRedoRequest(params);
      requireWorkspaceProject(req.projectId, deps.projectId);
      const casRoot = requireSceneCasRoot(deps);
      try {
        return await executeStudioSceneRedo(deps.connection, {
          projectId: req.projectId,
          casRoot,
          shotId: req.shotId,
          ...(req.expectedRevision !== undefined ? { expectedRevision: req.expectedRevision } : {}),
          opId: req.opId,
        });
      } catch (error) {
        mapStudioError(error);
      }
    },

    async sceneFrame(params: unknown): Promise<SceneFrameResult> {
      const req = parseSceneFrameRequest(params);
      requireWorkspaceProject(req.projectId, deps.projectId);
      const casRoot = requireSceneCasRoot(deps);
      let state;
      try {
        state = await readStudioSceneState(deps.connection, {
          projectId: req.projectId,
          casRoot,
          shotId: req.shotId,
          frame: req.frame,
        });
      } catch (error) {
        mapStudioError(error);
      }

      const outcome = await deps.facade.renderTarget(
        { projectId: req.projectId, headRevisionId: state.headRevisionId },
        { targetRef: `shot:${req.shotId}`, mode: "preview" },
      );
      const isPreviewOutcome = (outcome as { mode?: unknown }).mode === "preview";
      if (isPreviewOutcome && outcome.ok === true) {
        const previewResult = outcome as Extract<PreviewOutcome, { ok: true }>;
        const targetFrame =
          previewResult.frames.find((f) => f.frame === state.frame) ??
          previewResult.frames[Math.min(state.frame, previewResult.frames.length - 1)];
        const frameContentHash = targetFrame?.contentHash ?? null;
        if (frameContentHash !== null) {
          const previewProjection: WorkbenchPreviewProjection = {
            sessionId: previewResult.sessionId,
            revisionId: previewResult.revisionId,
            frameContentHash,
            frameCount: previewResult.frameCount,
            referenceEligible: false,
          };
          deps.recordPreview?.(previewProjection);
        }
        return {
          ok: true,
          projectId: req.projectId,
          shotId: req.shotId,
          revisionId: state.headRevisionId,
          frame: state.frame,
          frameCount: previewResult.frameCount,
          frameContentHash,
          renderTree: state.renderTree,
        };
      }

      const failure = outcome as Extract<PreviewOutcome, { ok: false }>;
      const detail = Array.isArray(failure.diagnostics)
        ? failure.diagnostics.map((d) => d.message).join(" | ")
        : "";
      const previewError = detail.length > 0 ? `${failure.reason}: ${detail}` : failure.reason;
      deps.recordPreviewFailure?.(failure.reason);
      return {
        ok: false,
        projectId: req.projectId,
        shotId: req.shotId,
        revisionId: state.headRevisionId,
        frame: state.frame,
        frameCount: 0,
        frameContentHash: null,
        renderTree: state.renderTree,
        previewError,
      };
    },
  };
}
