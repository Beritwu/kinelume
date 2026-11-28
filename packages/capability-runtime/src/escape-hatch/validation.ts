// Validation for the Engine Escape Hatch Contract
// (N03-06-engine-escape-hatch-contract).
//
// Satisfies docs/construction/ARCHITECTURE.md §3 I-1/I-2 and node §6.3/§10/§11.
//
// This validator is pure: it inspects only the value it is handed. It performs
// no filesystem access, no dynamic loading, and no code interpretation, so it
// introduces no code-execution channel (ARCHITECTURE.md §3 I-1, §4 I-9).
//
// Fail-closed: any violation marks the definition invalid and nothing about it
// is accepted. Unknown properties are refused outright so a definition can
// never carry a `code`/`script`/`inline`/`eval` payload (node §8).

import type {
  EscapeHatchDefinition,
  EscapeHatchOperation,
  EscapeHatchValidationIssue,
  EscapeHatchValidationResult,
  V1RendererId,
} from "./contract.js";
import {
  DEFERRED_RENDERER_IDS,
  ESCAPE_HATCH_DOCUMENT_REF_PATTERN,
  ESCAPE_HATCH_OPERATIONS_BY_RENDERER,
  ESCAPE_HATCH_VISIBILITY,
  V1_RENDERER_IDS,
} from "./contract.js";

/**
 * The only properties an {@link EscapeHatchDefinition} may carry.
 *
 * Anything else (`code`, `script`, `inline`, `eval`, `args`, `params`, ...) is
 * rejected: this is the concrete enforcement of "no inline code / no arbitrary
 * script channel" for the escape-hatch registration surface
 * (ARCHITECTURE.md §3 I-1/§4 I-9; node §8).
 */
const ALLOWED_DEFINITION_KEYS: readonly string[] = Object.freeze([
  "rendererId",
  "operation",
  "documentRef",
  "visibility",
]);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isV1RendererId(value: string): value is V1RendererId {
  return (V1_RENDERER_IDS as readonly string[]).includes(value);
}

function isDeferredRendererId(value: string): boolean {
  return (DEFERRED_RENDERER_IDS as readonly string[]).includes(value);
}

/**
 * Validate one escape-hatch definition.
 *
 * Checks, in order:
 *   1. the value is a non-null object;
 *   2. no unknown property is present (no inline code channel);
 *   3. `rendererId` is a non-empty string inside the frozen v1 scope
 *      (CORE/OPTIONAL/PLUGIN). DEFER ids get a precise "v1 DEFER" diagnostic;
 *      every other unknown id gets a "not in frozen v1 scope" diagnostic;
 *   4. `operation` is one of the fixed engine verbs allowed for that renderer,
 *      never a freeform string;
 *   5. `visibility` is present and exactly `"app"` (missing or any other value
 *      is refused — v1 has no model-visible escape hatch);
 *   6. `documentRef`, when supplied, is a non-empty content-addressed handle
 *      matching the frozen IR `EscapeHatch.documentRef` shape.
 *
 * Every discovered issue is collected so a caller gets a complete diagnostic.
 */
export function validateEscapeHatchDefinition(
  definition: EscapeHatchDefinition,
): EscapeHatchValidationResult {
  const issues: EscapeHatchValidationIssue[] = [];

  if (typeof definition !== "object" || definition === null) {
    return {
      valid: false,
      issues: [
        {
          path: "definition",
          message: "escape hatch definition must be a non-null object",
        },
      ],
    };
  }

  const record = definition as unknown as Record<string, unknown>;

  // (2) Unknown properties are refused: no hidden code channel.
  for (const key of Object.keys(record)) {
    if (!ALLOWED_DEFINITION_KEYS.includes(key)) {
      issues.push({
        path: `definition.${key}`,
        message:
          `definition.${key} is not an allowed escape-hatch field; ` +
          `escape hatches may carry no inline code or arbitrary-execution field ` +
          `(ARCHITECTURE.md §3 I-1/§4 I-9)`,
      });
    }
  }

  // (3) rendererId must be inside the frozen v1 renderer scope.
  const rendererId = record["rendererId"];
  let rendererIdValid = false;
  if (!isNonEmptyString(rendererId)) {
    issues.push({
      path: "definition.rendererId",
      message: "definition.rendererId is required and must be a non-empty string",
    });
  } else if (isV1RendererId(rendererId)) {
    rendererIdValid = true;
  } else if (isDeferredRendererId(rendererId)) {
    issues.push({
      path: "definition.rendererId",
      message:
        `definition.rendererId "${rendererId}" is a v1 DEFER renderer and is ` +
        `not in the frozen v1 scope (ARCHITECTURE.md §5); escape hatches may ` +
        `only be registered for CORE/OPTIONAL/PLUGIN renderers`,
    });
  } else {
    issues.push({
      path: "definition.rendererId",
      message:
        `definition.rendererId "${rendererId}" is not in the frozen v1 ` +
        `renderer scope (ARCHITECTURE.md §5: CORE/OPTIONAL/PLUGIN only); got ` +
        JSON.stringify(rendererId),
    });
  }

  // (4) operation must be a fixed engine verb for the resolved renderer.
  const operation = record["operation"];
  if (!isNonEmptyString(operation)) {
    issues.push({
      path: "definition.operation",
      message: "definition.operation is required and must be a non-empty string",
    });
  } else if (rendererIdValid) {
    const allowed: readonly EscapeHatchOperation[] =
      ESCAPE_HATCH_OPERATIONS_BY_RENDERER[rendererId as V1RendererId];
    if (!(allowed as readonly string[]).includes(operation)) {
      issues.push({
        path: "definition.operation",
        message:
          `definition.operation ${JSON.stringify(operation)} is not a fixed ` +
          `engine verb for renderer "${rendererId}"; allowed: ` +
          allowed.map((op) => `"${op}"`).join(" | "),
      });
    }
  }

  // (5) visibility must be present and exactly "app".
  const visibility = record["visibility"];
  if (visibility !== ESCAPE_HATCH_VISIBILITY) {
    issues.push({
      path: "definition.visibility",
      message:
        `definition.visibility must be ${JSON.stringify(ESCAPE_HATCH_VISIBILITY)}; ` +
        `v1 supports only app-only (model-invisible) escape hatches, got ` +
        JSON.stringify(visibility),
    });
  }

  // (6) documentRef, when supplied, must be a content-addressed handle.
  const documentRef = record["documentRef"];
  if (documentRef !== undefined) {
    if (
      !isNonEmptyString(documentRef) ||
      !ESCAPE_HATCH_DOCUMENT_REF_PATTERN.test(documentRef)
    ) {
      issues.push({
        path: "definition.documentRef",
        message:
          `definition.documentRef must be a content-addressed handle of the ` +
          `form "sha256:<64 lowercase hex>", got ${JSON.stringify(documentRef)}`,
      });
    }
  }

  return {
    valid: issues.length === 0,
    issues,
  };
}
