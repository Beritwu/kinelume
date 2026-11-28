// N08-03-ups-state-model — R-P4 committed-input guard for render/export/verify.
//
// Authority: docs/research/motion-mcp-arch-review/16-ui-project-state-boundary.md
//   R-P4: 导出与 Verifier 只读已提交的 P 修订；S 层乐观覆盖不得作为导出/验收输入.
//
// The render/validate path may read only the committed P revision handle
// (`projectRef`) plus the U-layer selected shot; it must never read an S-layer
// optimistic overlay/draft. These helpers produce the render context from the
// committed ref and fail closed if a draft field is ever mixed in.
import type { TranslationContext } from "../translate/contract.js";
import type { SessionProjection } from "../session/index.js";

/**
 * Field names that only ever belong to the S layer's uncommitted overlay. Their
 * presence in a render/validate input is an R-P4 violation.
 */
export const DRAFT_FIELD_NAMES = [
  "optimisticOverlay",
  "overlay",
  "draft",
  "pendingPreview",
  "previewParams",
] as const;

/** Error raised when an uncommitted draft field would reach a render/verify input. */
export class CommittedInputError extends Error {
  readonly code = "render-input-not-committed";

  constructor(message: string) {
    super(message);
    this.name = "CommittedInputError";
  }
}

/**
 * Build the render/validate translation context from the committed P ref only.
 * `currentShotId` is the U-layer selected shot the B-group tools need (N08-02
 * contract), passed explicitly by the View; it is never read from the S-layer
 * optimistic overlay. The Project identity/head come exclusively from
 * `projectRef`.
 */
export function committedRenderContext(
  projection: SessionProjection,
  currentShotId?: string,
): TranslationContext {
  const base = {
    projectId: projection.projectRef.projectId,
    headRevisionId: projection.projectRef.headRevisionId,
  };
  return typeof currentShotId === "string" && currentShotId.length > 0
    ? { ...base, currentShotId }
    : base;
}

/** Recursively reject any value carrying an uncommitted S-layer draft field. */
export function assertNoDraftLeak(value: unknown, path = ""): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoDraftLeak(entry, `${path}[${index}]`));
    return;
  }
  if (typeof value !== "object" || value === null) {
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if ((DRAFT_FIELD_NAMES as readonly string[]).includes(key)) {
      throw new CommittedInputError(
        `render/verify input${path.length > 0 ? ` at ${path}` : ""} contains S-layer draft field ${JSON.stringify(key)} (R-P4)`,
      );
    }
    assertNoDraftLeak(entry, `${path}.${key}`);
  }
}

/**
 * Pass a tool input through to the render/validate path only if neither the
 * committed context nor the input carries an S-layer draft field. The tool input
 * is forwarded verbatim (this function never merges project state into it).
 */
export function committedRenderInput<T>(
  projection: SessionProjection,
  toolInput: T,
  currentShotId?: string,
): { readonly context: TranslationContext; readonly input: T } {
  const context = committedRenderContext(projection, currentShotId);
  assertNoDraftLeak(context);
  assertNoDraftLeak(toolInput);
  return { context, input: toolInput };
}
