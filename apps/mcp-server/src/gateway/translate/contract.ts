// N08-02-gateway-command-translation — translation-layer contracts.
//
// A "translation" is the pure mapping from (validated frozen tool input, explicit
// session context) to exactly one Core Agent Facade operation. The gateway owns
// no Project truth and computes no Project fields (ARCHITECTURE.md §2.1 AI-02;
// `16-ui-project-state-boundary.md` R-S1/R-S2): every business decision (id
// minting, targetRef resolution, renderer selection, adapter injection, export,
// artifact probing) happens inside `@motion/core/agent-facade` (ACR-002 ruling
// point 4).
//
// The gateway depends on the *frozen* N08-01-FIX-01 surface for its inputs and on
// the frozen CORE-AGENT-FACADE-01 surface for its outputs; it does not import any
// concrete renderer, project-store, capability-runtime or verifier package.
import type {
  AgentFacade,
  CameraMoveToolInput,
  CreateShotToolInput,
  FindRecipeToolInput,
  ListShotsToolInput,
  RenderToolInput,
  SessionContext,
  SetTimeToolInput,
  TransitionToolInput,
  UpdateShotToolInput,
  ValidateToolInput,
} from "@motion/core/agent-facade";

// Re-export the Core facade tool-shaped input types the translators produce.
export type {
  AgentFacade,
  CameraMoveToolInput,
  CreateShotToolInput,
  FindRecipeToolInput,
  ListShotsToolInput,
  RenderToolInput,
  SessionContext,
  SetTimeToolInput,
  TransitionToolInput,
  UpdateShotToolInput,
  ValidateToolInput,
};

/**
 * Explicit session context the gateway threads into every translation.
 *
 * `projectId` + `headRevisionId` are the ACR-002 ruling point 5 `SessionContext`
 * (the ACR-001 canonical head used as the CAS guard on every write). The optional
 * `currentShotId` is the U-layer "selected shot" owned by N08-03
 * (`16-ui-project-state-boundary.md` R-U1): the frozen `camera_move`/`transition`
 * schemas carry no shot id ("apply to the current shot"), so N08-03 resolves it
 * and passes it explicitly. It is never persisted as Project truth.
 */
export interface TranslationContext extends SessionContext {
  readonly currentShotId?: string;
}

/**
 * The raw `camera_move` arguments exactly as frozen by N08-01-FIX-01 — note the
 * absence of `shotId` (the session supplies it) and the presence of `amount`,
 * which no registered N03-02 parameter accepts; the facade rejects it rather than
 * silently dropping it.
 */
export interface CameraMoveToolArgs {
  readonly direction: string;
  readonly amount?: number;
  readonly easing?: string;
  readonly durationFrames: number;
}

/** The raw `transition` arguments (no `shotId`; the session supplies it). */
export interface TransitionToolArgs {
  readonly kind: string;
  readonly durationFrames: number;
  readonly easing?: string;
}

/**
 * A translated call: which frozen tool produced it, which facade operation it
 * maps to, and the exact facade input. `input` is a pure function of the
 * validated tool input plus the session context — no hidden state, no cache.
 */
export type FacadeInvocation =
  | {
      readonly tool: "create_shot";
      readonly operation: "createShot";
      readonly input: CreateShotToolInput;
    }
  | {
      readonly tool: "update_shot";
      readonly operation: "updateShot";
      readonly input: UpdateShotToolInput;
    }
  | {
      readonly tool: "list_shots";
      readonly operation: "listShots";
      readonly input: ListShotsToolInput;
    }
  | {
      readonly tool: "set_time";
      readonly operation: "setTime";
      readonly input: SetTimeToolInput;
    }
  | {
      readonly tool: "camera_move";
      readonly operation: "cameraMove";
      readonly input: CameraMoveToolInput;
    }
  | {
      readonly tool: "transition";
      readonly operation: "transition";
      readonly input: TransitionToolInput;
    }
  | {
      readonly tool: "find_recipe";
      readonly operation: "findRecipe";
      readonly input: FindRecipeToolInput;
    }
  | {
      readonly tool: "validate";
      readonly operation: "validateTarget";
      readonly input: ValidateToolInput;
    }
  | {
      readonly tool: "render";
      readonly operation: "renderTarget";
      readonly input: RenderToolInput;
    };

/** The facade method names the gateway may call (no free-payload escape hatch). */
export type FacadeOperation = FacadeInvocation["operation"];
