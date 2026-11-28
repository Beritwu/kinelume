// CORE-AGENT-FACADE-01 — targetRef resolution.
//
// The frozen `render`/`validate` tool surfaces carry an opaque `targetRef`
// string. Resolving it against Core truth is a Core responsibility (ACR-002
// ruling point 4); the Gateway must never parse it.
//
// Grammar (v1, documented, closed):
//   shot:<shotId>        a Shot in the session project
//   project:<projectId>  the whole session project (must equal ctx.projectId)
//   artifact:<contentHash> a published content-addressed final artifact
//
// A reference to a shot/project outside the session context is rejected: it
// cannot be resolved with the explicit session truth the facade was given.
import { TargetRefError } from "./errors.js";
import type { SessionContext } from "./contract.js";

/** A resolved target reference. */
export type ResolvedTarget =
  | { readonly kind: "shot"; readonly projectId: string; readonly shotId: string }
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "artifact"; readonly projectId: string; readonly artifactRef: string };

const SHOT_PREFIX = "shot:";
const PROJECT_PREFIX = "project:";
const ARTIFACT_PREFIX = "artifact:";

function requireNonEmpty(value: string, label: string, targetRef: string): string {
  if (value.length === 0) {
    throw new TargetRefError(targetRef, `${label} must be non-empty`);
  }
  return value;
}

/**
 * Parse and resolve a `targetRef` against the session context.
 *
 * Throws {@link TargetRefError} for an unknown prefix, an empty identifier, a
 * project reference that is not the session project, or a missing context.
 */
export function resolveTargetRef(targetRef: string, ctx: SessionContext): ResolvedTarget {
  if (typeof targetRef !== "string" || targetRef.length === 0) {
    throw new TargetRefError(String(targetRef), "must be a non-empty string");
  }
  if (targetRef.startsWith(SHOT_PREFIX)) {
    const shotId = requireNonEmpty(targetRef.slice(SHOT_PREFIX.length), "shot id", targetRef);
    return { kind: "shot", projectId: ctx.projectId, shotId };
  }
  if (targetRef.startsWith(PROJECT_PREFIX)) {
    const projectId = requireNonEmpty(
      targetRef.slice(PROJECT_PREFIX.length),
      "project id",
      targetRef,
    );
    if (projectId !== ctx.projectId) {
      throw new TargetRefError(
        targetRef,
        `references project ${JSON.stringify(projectId)} but the session project is ` +
          JSON.stringify(ctx.projectId),
      );
    }
    return { kind: "project", projectId };
  }
  if (targetRef.startsWith(ARTIFACT_PREFIX)) {
    const artifactRef = requireNonEmpty(
      targetRef.slice(ARTIFACT_PREFIX.length),
      "artifact ref",
      targetRef,
    );
    return { kind: "artifact", projectId: ctx.projectId, artifactRef };
  }
  throw new TargetRefError(
    targetRef,
    `unknown target kind; expected one of "${SHOT_PREFIX}", "${PROJECT_PREFIX}", "${ARTIFACT_PREFIX}"`,
  );
}
