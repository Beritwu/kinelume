// N08-03-ups-state-model — the runtime U/S/P router (§6.4/§6.5/§6.7).
//
// Every UI-originated action passes through `classifyAction` and is routed to a
// layer handler:
//   U -> this View's local container only (never a Core Command);
//   S -> the optimistic overlay only (never a Core Command; R-S1/R-S2);
//   P -> exactly one injected project sink call (the N08-02 `callTool` boundary),
//        committed only on an explicit apply / gesture end (R-U2);
//   M -> the conversational channel (`ui/message` / `ui/update-model-context`
//        equivalent): neither U nor P is written (R-M1);
//   H -> the Host UI channel (`ui/request-display-mode`): neither U nor P.
//
// R-U2 (frequency discipline): `beginGesture`/`updateGesture` only touch U/S;
// `endGesture`/an explicit apply emits exactly one P command. This module counts
// emitted commands so a test can assert "10 high-frequency updates + 1 apply = 1
// command" and "a U action = 0 commands".
//
// This module is pure orchestration: it computes no Project field (it forwards
// the caller's {@link ToolInvocation} verbatim) and holds no Project truth.
import {
  type ActionKind,
  type ActionLayer,
  type ToolInvocation,
  type UiAction,
} from "./actions.js";
import {
  classifyActionDetailed,
  type Classification,
  type ClassificationRule,
} from "./classify.js";
import { createUiStateStore, type UiState, type UiStateStore } from "./u-state.js";

/** A message destined for the conversational channel (M). */
export interface UiMessage {
  readonly kind: ActionKind;
  readonly text: string;
}

/**
 * The injected channels a router dispatches to. `applyProject` is the ONLY path
 * from a UI action to a Project revision, and it forwards an explicit tool
 * invocation (never a Project field), so the View cannot invent Core commands.
 */
export interface RouterSinks {
  readonly applyProject: (invocation: ToolInvocation) => Promise<unknown>;
  readonly sendMessage: (message: UiMessage) => void;
  readonly requestDisplayMode: (mode: string) => void;
}

/** A router-level failure (a P action without an explicit invocation). */
export class RouterError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "RouterError";
    this.code = code;
  }
}

/** The outcome of one dispatch. */
export interface RouterOutcome {
  readonly layer: ActionLayer;
  readonly rule: ClassificationRule;
  readonly commandEmitted: boolean;
}

/** A read-only view of the router state for tests. */
export interface RouterSnapshot {
  readonly commandCount: number;
  readonly overlay: Readonly<Record<string, unknown>>;
  readonly gestureActive: boolean;
  readonly uiState: UiState;
  readonly uiDiscarded: boolean;
}

/** The runtime router. */
export interface Router {
  dispatch(action: UiAction): Promise<RouterOutcome>;
  /** Begin a high-frequency gesture (drag/scrub/slider); only U/S will change. */
  beginGesture(kind: ActionKind): void;
  /** A gesture tick: updates U (scrub) or the S overlay (slider); never a command. */
  updateGesture(value: number): void;
  /** End the gesture / apply: emits at most one P command. */
  endGesture(apply: UiAction): Promise<RouterOutcome>;
  snapshot(): RouterSnapshot;
  /** `ui/resource-teardown` equivalent: drop the U container. */
  discardUi(): void;
}

function outcome(classification: Classification, commandEmitted: boolean): RouterOutcome {
  return { layer: classification.layer, rule: classification.rule, commandEmitted };
}

/** Create a router bound to its injected channels. */
export function createRouter(sinks: RouterSinks): Router {
  const store: UiStateStore = createUiStateStore();
  const overlay = new Map<string, unknown>();
  let commandCount = 0;
  let gestureActive = false;
  let gestureKind: ActionKind | null = null;

  async function emitProject(action: UiAction): Promise<RouterOutcome> {
    const classification = classifyActionDetailed(action);
    if (action.invocation === undefined) {
      throw new RouterError(
        "missing-invocation",
        `P-layer action ${action.kind} requires an explicit tool invocation`,
      );
    }
    commandCount += 1;
    await sinks.applyProject(action.invocation);
    return outcome(classification, true);
  }

  async function dispatch(action: UiAction): Promise<RouterOutcome> {
    const classification = classifyActionDetailed(action);
    switch (classification.layer) {
      case "U":
        store.apply(action);
        return outcome(classification, false);
      case "S": {
        overlay.set(action.draftKey ?? action.kind, action.draftValue ?? action.value);
        return outcome(classification, false);
      }
      case "P":
        return emitProject(action);
      case "M":
        sinks.sendMessage({ kind: action.kind, text: action.message ?? "" });
        return outcome(classification, false);
      case "H":
        // Display-mode request: sent on the Host UI channel (R-U3) and recorded
        // as a U-layer display field (R-U1). Never a Project write.
        sinks.requestDisplayMode(action.displayMode ?? "");
        store.apply(action);
        return outcome(classification, false);
    }
  }

  return {
    dispatch,

    beginGesture(kind: ActionKind): void {
      gestureActive = true;
      gestureKind = kind;
    },

    updateGesture(value: number): void {
      if (!gestureActive || gestureKind === null) {
        throw new RouterError("no-active-gesture", "updateGesture called without beginGesture");
      }
      const classification = classifyActionDetailed({ kind: gestureKind });
      if (classification.layer === "S") {
        overlay.set(gestureKind, value);
      } else {
        // U-layer gesture (scrub/seek): only the local cursor moves.
        store.apply({ kind: "seek", frame: value });
      }
    },

    async endGesture(apply: UiAction): Promise<RouterOutcome> {
      gestureActive = false;
      gestureKind = null;
      return dispatch(apply);
    },

    snapshot(): RouterSnapshot {
      return {
        commandCount,
        overlay: Object.fromEntries(overlay),
        gestureActive,
        uiState: store.getState(),
        uiDiscarded: store.isDiscarded(),
      };
    },

    discardUi(): void {
      store.discard();
    },
  };
}
