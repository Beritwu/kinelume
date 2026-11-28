// N08-01-tool-surface-schema-freeze — frozen model-visible tool contract.
//
// Authority:
//   - docs/construction/ARCHITECTURE.md §2.1 AI-04: family-level tools <= ~16;
//     tool names carry no Renderer / action-variant / recipe name; a Renderer is
//     only an enum value or decided by Core.
//   - docs/construction/ARCHITECTURE.md §6 (MCP 工具面冻结, S1–S4) and §7-3:
//     "模型侧永不出现 Renderer 名" is already adjudicated — this node only
//     implements it.
//   - docs/construction/N08-mcp-app-gateway/N08-01-tool-surface-schema-freeze.md
//     §6/§7/§8/§9.
//   - docs/construction/architecture-changes/ACR-002.md, whose approved revised
//     resolution narrows the frozen surface to the 9 V1 capabilities that have a
//     real Runtime, and drops `create_shot.intent`. The `<= ~16` ceiling remains
//     an upper bound, never a required exact count (see
//     `docs/construction/proof/N08-01-FIX-01.md`).
//
// This module is pure data/types: no gateway translation, no I/O, no renderer
// execution. Translation to Core Commands is N08-02.

/**
 * The SEP-1865 `_meta.ui.visibility` vocabulary. Every tool frozen by this node
 * is model-visible: `["model","app"]` (node §6.3). Dangerous / escape-hatch
 * tooling is explicitly out of scope here and belongs to N08-05.
 */
export const VISIBILITY_VALUES = ["model", "app"] as const;

/** One member of {@link VISIBILITY_VALUES}. */
export type ToolVisibility = (typeof VISIBILITY_VALUES)[number];

/**
 * A model-visible MCP tool descriptor: `name` + `description` + `inputSchema`,
 * plus the SEP-1865 `_meta.ui.visibility` field required by node §6.3.
 *
 * `inputSchema` is typed as a plain record so every descriptor is a
 * language-neutral JSON Schema value (ARCHITECTURE.md §2.2 AI-05); the concrete
 * shape is enforced by `assertJsonSchemaWellFormed`.
 */
export interface ToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly _meta: {
    readonly ui: {
      readonly visibility: readonly ToolVisibility[];
    };
  };
}

/**
 * Exact frozen size of the model-visible tool surface (S1; node §6/§8). The
 * surface is narrowed by ACR-002 and `N08-01-FIX-01` to the capabilities whose
 * Runtime actually exists in V1: exactly 9 tools
 * (`create_shot`, `update_shot`, `list_shots`, `set_time`, `camera_move`,
 * `transition`, `find_recipe`, `validate`, `render`). `AI-04`'s `<= ~16` is an
 * upper bound, not a required exact count. Families without a Runtime
 * (`animate_*`, `particle_field`, `apply_effect`, `compose_recipe`) are withheld
 * rather than exposed as fake capabilities (see
 * `docs/construction/proof/N08-01-FIX-01.md`).
 */
export const TOOL_SURFACE_SIZE = 9;

/**
 * Renderer names that MUST NOT appear in any tool name (S2; `15` §5.2 rule 2;
 * ARCHITECTURE.md §7-3). The regex built from this list is applied to tool names
 * only — a Renderer id is still legal as a `render.renderer` enum value.
 */
export const FORBIDDEN_RENDERER_NAMES = [
  "remotion",
  "canvas",
  "skia",
  "ffmpeg",
  "hyperframes",
  "svg",
  "three",
  "blender",
  "manim",
] as const;

/** Case-insensitive alternation over {@link FORBIDDEN_RENDERER_NAMES}. */
export const FORBIDDEN_RENDERER_NAME_PATTERN = new RegExp(
  `(${FORBIDDEN_RENDERER_NAMES.join("|")})`,
  "i",
);

/**
 * The four capability-family groups from `15` §5.1 (A/B/C/D). Group letters are
 * retained verbatim so the count resolution stays auditable; after ACR-002 the B
 * group holds only the families with a V1 Runtime (`camera_move`, `transition`)
 * and the C group only `find_recipe`.
 */
export const TOOL_GROUPS = [
  "project-lifecycle",
  "motion-primitive",
  "knowledge-recipe",
  "gate-render",
] as const;

/** One member of {@link TOOL_GROUPS}. */
export type ToolGroup = (typeof TOOL_GROUPS)[number];

/**
 * Closed easing vocabulary, mirroring `packages/protocol/schema/easing.schema.json`
 * `type` enum (ARCHITECTURE.md §2.2 AI-07). Kept as a literal here so this node
 * adds no cross-package dependency; the mirror is asserted in the tests.
 */
export const EASING_TYPES = [
  "linear",
  "easeIn",
  "easeOut",
  "easeInOut",
  "spring",
  "backOut",
  "elasticOut",
  "cubicBezier",
] as const;

/**
 * The v1 CORE renderer ids usable as the `render.renderer` optional override
 * enum, mirroring N05-03 `CORE_RENDERER_IDS`
 * (`packages/core/src/renderer-selection/contract.ts`).
 *
 * ACR-FACTORY-C-HOST-001 (FP09): Remotion is the single composition host, so the
 * only selectable renderer id is `remotion`; Canvas is a read-only legacy id and
 * an override naming it is refused by Core. These are enum VALUES, never
 * tool-name fragments (S2).
 */
export const CORE_RENDERER_IDS = ["remotion"] as const;

/**
 * Names of the N03-05 built-in Recipe self-check samples. They are retrieval
 * data only and must never become tool names (S3; node §10.5).
 */
export const BUILTIN_RECIPE_IDS = ["product-hero-reveal", "soft-title-intro"] as const;

/**
 * Un-typed, free-payload entry points that are forbidden as tools (`15` §3.3;
 * node §8, AC5). Used by the regression test.
 */
export const FORBIDDEN_FREE_PAYLOAD_TOOL_NAMES = [
  "motion.execute",
  "execute",
  "run_arbitrary",
  "eval",
  "exec",
] as const;
