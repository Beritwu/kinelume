// N08-02-gateway-command-translation — the nine pure translators.
//
// One function per frozen N08-01-FIX-01 V1 tool (ACR-002 narrowed the surface to
// 9). Each translator takes the schema-validated tool input plus the explicit
// session context and returns exactly one `FacadeInvocation`. The only permitted
// transformation is field rename / nesting plus the explicit session injection of
// the selected shot id for the two shot-implicit B tools. No value is computed,
// no Project field is derived, and no state is read or written.
import type {
  CameraMoveToolArgs,
  CreateShotToolInput,
  FacadeInvocation,
  FindRecipeToolInput,
  ListShotsToolInput,
  RenderToolInput,
  SetTimeToolInput,
  TransitionToolArgs,
  TranslationContext,
  UpdateShotToolInput,
  ValidateToolInput,
} from "./contract.js";
import { GatewayToolError } from "../errors.js";

/** Inject the U-layer selected shot id (N08-03), or fail a session precondition. */
function requireCurrentShot(ctx: TranslationContext): string {
  const shotId = ctx.currentShotId;
  if (shotId === undefined || shotId.length === 0) {
    throw new GatewayToolError(
      "no-current-shot",
      "camera_move/transition apply to the current shot, but the session context carries no selected shot",
    );
  }
  return shotId;
}

// ---------------------------------------------------------------------------
// A group — project/shot lifecycle → N02-06 commands through the facade
// ---------------------------------------------------------------------------

/** `create_shot` → `facade.createShot`; id/startFrame/renderer stay Core's. */
export function translateCreateShot(input: CreateShotToolInput): FacadeInvocation {
  return { tool: "create_shot", operation: "createShot", input };
}

/** `update_shot` → `facade.updateShot` (patch or op="remove"). */
export function translateUpdateShot(input: UpdateShotToolInput): FacadeInvocation {
  return { tool: "update_shot", operation: "updateShot", input };
}

/** `list_shots` → `facade.listShots` (the N02-06 public read query). */
export function translateListShots(input: ListShotsToolInput): FacadeInvocation {
  return { tool: "list_shots", operation: "listShots", input };
}

/**
 * `set_time` → `facade.setTime`, a U-layer session cursor. It is deliberately
 * *not* a Core Command and produces no Project revision (ACR-002 §6.1).
 */
export function translateSetTime(input: SetTimeToolInput): FacadeInvocation {
  return { tool: "set_time", operation: "setTime", input };
}

// ---------------------------------------------------------------------------
// B group — motion primitives → N03-04 resolution inside the facade
// ---------------------------------------------------------------------------

/**
 * `camera_move` → `facade.cameraMove`. The frozen schema has no `shotId`; the
 * session's selected shot is injected explicitly. Every other field (`amount`,
 * `easing`, ...) is forwarded unchanged so the facade, not the gateway, rejects
 * anything the Runtime cannot honour.
 */
export function translateCameraMove(
  input: CameraMoveToolArgs,
  ctx: TranslationContext,
): FacadeInvocation {
  return {
    tool: "camera_move",
    operation: "cameraMove",
    input: {
      shotId: requireCurrentShot(ctx),
      direction: input.direction,
      durationFrames: input.durationFrames,
      ...(input.amount !== undefined ? { amount: input.amount } : {}),
      ...(input.easing !== undefined ? { easing: input.easing } : {}),
    },
  };
}

/** `transition` → `facade.transition`, injecting the session's selected shot. */
export function translateTransition(
  input: TransitionToolArgs,
  ctx: TranslationContext,
): FacadeInvocation {
  return {
    tool: "transition",
    operation: "transition",
    input: {
      shotId: requireCurrentShot(ctx),
      kind: input.kind,
      durationFrames: input.durationFrames,
      ...(input.easing !== undefined ? { easing: input.easing } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// C group — recipe retrieval → N03-05 through the facade
// ---------------------------------------------------------------------------

/** `find_recipe` → `facade.findRecipe` (retrieval only). */
export function translateFindRecipe(input: FindRecipeToolInput): FacadeInvocation {
  return { tool: "find_recipe", operation: "findRecipe", input };
}

// ---------------------------------------------------------------------------
// D group — gate/render → N06-02 / N05-03+N05-05 through the facade
// ---------------------------------------------------------------------------

/** `validate` → `facade.validateTarget`; the opaque `targetRef` is not parsed. */
export function translateValidate(input: ValidateToolInput): FacadeInvocation {
  return { tool: "validate", operation: "validateTarget", input };
}

/**
 * `render` → `facade.renderTarget`. The optional `renderer` override is forwarded
 * verbatim; when the tool call omits it, the key stays absent so Core's N05-03
 * selection decides (the gateway never guesses a default; AC2).
 */
export function translateRender(input: RenderToolInput): FacadeInvocation {
  return { tool: "render", operation: "renderTarget", input };
}

// ---------------------------------------------------------------------------
// The closed registry: exactly the 9 frozen tools, no free-payload branch.
// ---------------------------------------------------------------------------

/**
 * The tool names this layer can translate, in frozen surface order. Deliberately a
 * literal closed list (not derived from a wildcard): the 7 ACR-002-withheld /
 * deleted tools have no translator, and there is no `motion.execute`-style
 * pass-through.
 */
export const TRANSLATOR_TOOL_NAMES = [
  "create_shot",
  "update_shot",
  "list_shots",
  "set_time",
  "camera_move",
  "transition",
  "find_recipe",
  "validate",
  "render",
] as const;

/** One member of {@link TRANSLATOR_TOOL_NAMES}. */
export type TranslableToolName = (typeof TRANSLATOR_TOOL_NAMES)[number];

/**
 * Dispatch a validated tool input to its translator. `input` is `unknown` at the
 * boundary because it arrives as JSON; it is narrowed here to the shape the
 * frozen schema already guaranteed (the caller validates first). An unknown tool
 * name is a hard error — there is no catch-all branch.
 */
export function translateTool(
  toolName: string,
  input: unknown,
  ctx: TranslationContext,
): FacadeInvocation {
  switch (toolName) {
    case "create_shot":
      return translateCreateShot(input as CreateShotToolInput);
    case "update_shot":
      return translateUpdateShot(input as UpdateShotToolInput);
    case "list_shots":
      return translateListShots(input as ListShotsToolInput);
    case "set_time":
      return translateSetTime(input as SetTimeToolInput);
    case "camera_move":
      return translateCameraMove(input as CameraMoveToolArgs, ctx);
    case "transition":
      return translateTransition(input as TransitionToolArgs, ctx);
    case "find_recipe":
      return translateFindRecipe(input as FindRecipeToolInput);
    case "validate":
      return translateValidate(input as ValidateToolInput);
    case "render":
      return translateRender(input as RenderToolInput);
    default:
      throw new GatewayToolError(
        "unknown-tool",
        `no translator for tool ${JSON.stringify(toolName)}; the frozen surface is the 9 V1 tools`,
      );
  }
}
