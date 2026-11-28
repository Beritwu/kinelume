// FP09-single-remotion-host — legacy renderer identity and the binding write gate
// (ACR-FACTORY-C-HOST-001 §6 item 3).
//
// With Remotion as the single composition host, `rendererId=canvas` is a
// READ-ONLY historical identity: an existing Shot bound to it stays readable and
// its render identity stays visible in provenance, but no NEW binding may carry
// it. The selector in `@motion/core` never chooses a canvas render path; this
// module is the data-layer half of that rule, enforced where a binding is
// actually persisted (the N02-06 command layer calls
// {@link assertRendererBindingWritable} before writing).
//
// The legacy id set is deliberately duplicated here rather than imported from
// `@motion/core` (ARCHITECTURE.md §9: `packages/project-store` is the lowest
// layer and must not depend on core). The one production consumer keeps the two
// lists aligned.

/** Renderer ids retained read-only for existing Shot bindings. */
export const LEGACY_RENDERER_IDS = ["canvas"] as const;

/** One member of {@link LEGACY_RENDERER_IDS}. */
export type LegacyRendererId = (typeof LEGACY_RENDERER_IDS)[number];

/** Runtime membership test for a read-only legacy renderer id. */
export function isLegacyRendererId(value: unknown): value is LegacyRendererId {
  return typeof value === "string" && (LEGACY_RENDERER_IDS as readonly string[]).includes(value);
}

/** Stable structured code for a refused legacy-renderer write. */
export const LEGACY_RENDERER_WRITE_REJECTED = "legacy-renderer-write-rejected";

/**
 * Raised when a NEW Shot binding would persist a read-only legacy renderer id.
 *
 * This is fail-closed: the write is refused entirely, nothing is stored, and the
 * caller receives the offending `rendererId` plus the remediation (run the
 * explicit legacy-canvas migration).
 */
export class LegacyRendererWriteError extends Error {
  public readonly code = LEGACY_RENDERER_WRITE_REJECTED;
  public readonly rendererId: unknown;

  public constructor(rendererId: unknown) {
    super(
      `refusing to persist a new renderer binding with the read-only legacy renderer id ` +
        `${JSON.stringify(rendererId)}; Canvas is no longer a composition host ` +
        "(ACR-FACTORY-C-HOST-001 §6 item 3). Existing canvas bindings are readable and are " +
        "converted by the explicit legacy-canvas migration, not by new writes.",
    );
    this.name = "LegacyRendererWriteError";
    this.rendererId = rendererId;
  }
}

/**
 * Write gate for a renderer binding: throws {@link LegacyRendererWriteError} when
 * `rendererId` is a read-only legacy id, and otherwise returns normally.
 *
 * Called by the N02-06 `createShot`/`updateShot` command paths before any row is
 * written, so a new canvas binding is refused fail-closed.
 */
export function assertRendererBindingWritable(rendererId: unknown): void {
  if (isLegacyRendererId(rendererId)) {
    throw new LegacyRendererWriteError(rendererId);
  }
}
