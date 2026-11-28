// FP18-mcp-app-workbench-ui — the read-only refresh protocol.
//
// Authority: ACR-FACTORY-FP18-001 §6 item 1 — "a read-only refresh protocol re-reads
// Core each time so the view cannot drift; the view stores nothing authoritative".
//
// The refresher holds NO state: every `refresh()` issues exactly one `getProjection`
// operation over the single channel and returns the fresh snapshot. The View replaces
// its cached projection with the result, so a projection can never drift from Core —
// there is no cache to go stale, only the last read. On teardown the cache is dropped.

import {
  assertWorkbenchProjection,
  type WorkbenchProjection,
} from "./projection.js";
import {
  WORKBENCH_OPERATION_METHODS,
  parseGetProjectionRequest,
  WorkbenchOperationError,
} from "./operations.js";

/**
 * The one channel the View issues app-only operations over. In production this is the
 * View's single JSON-RPC connection (`connection.uiRequest`); in tests it is a recorder
 * or an in-process dispatcher bridge. There is exactly one such channel (`AI-03`).
 */
export interface WorkbenchChannel {
  request(method: string, params: unknown): Promise<unknown>;
}

/** The read-only refresher: `refresh(projectId)` always re-reads Core. */
export interface ProjectionRefresher {
  refresh(projectId: string): Promise<WorkbenchProjection>;
}

/**
 * Create the refresher over the single channel. No projection is captured here; the
 * caller owns the (discardable, non-authoritative) cache that `refresh` replaces.
 */
export function createProjectionRefresher(channel: WorkbenchChannel): ProjectionRefresher {
  return {
    async refresh(projectId: string): Promise<WorkbenchProjection> {
      const request = parseGetProjectionRequest({ projectId });
      const result = await channel.request(WORKBENCH_OPERATION_METHODS.getProjection, request);
      try {
        assertWorkbenchProjection(result);
      } catch (error) {
        throw new WorkbenchOperationError(
          "operation-failed",
          `getProjection returned a value that is not a truth-free projection: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      return result;
    },
  };
}
