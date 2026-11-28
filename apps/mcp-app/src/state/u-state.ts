// N08-03-ups-state-model — the U layer (UI state) container.
//
// Authority: docs/research/motion-mcp-arch-review/16-ui-project-state-boundary.md
//   R-U1: U 层 = {播放帧与播放态、选中 shot、面板/布局/zoom、滚动/hover、
//   display mode 请求、未 apply 的临时预览参数}; U 层必须可丢弃
//   (`ui/resource-teardown` 后丢失不报错), 不得被导出读取。
//
// This container holds ONLY those fields. It is intentionally stateless w.r.t.
// Project truth: nothing here is persisted, versioned, or readable by the
// render/export/Verifier path (R-P4). A `ui/resource-teardown` equivalent is
// {@link UiStateStore.discard}, which clears the container and never throws.
import type { UiAction } from "./actions.js";

/** Playback frame and playback state (R-U1: 播放帧与播放态). */
export interface UiPlayback {
  readonly frame: number;
  readonly playing: boolean;
  readonly loop: boolean;
}

/** Panel/layout/zoom (R-U1: 面板/布局/zoom). */
export interface UiPanelState {
  readonly open: boolean;
  readonly layout: string;
  readonly zoom: number;
}

/**
 * The exact R-U1 U-layer state. All fields are plain display state; none of them
 * is part of the render input closure (`16` R-P2).
 */
export interface UiState {
  readonly playback: UiPlayback;
  /** R-U1: 选中 shot. */
  readonly selectedShotId: string | null;
  readonly panel: UiPanelState;
  /** R-U1: 滚动. */
  readonly scroll: number;
  /** R-U1: hover. */
  readonly hoverShotId: string | null;
  /** R-U1: display mode 请求 (routed to the Host channel, not Project). */
  readonly displayModeRequest: string | null;
  /** R-U1: 未 apply 的临时预览参数 (local, never read by export). */
  readonly pendingPreview: Readonly<Record<string, unknown>>;
}

/** A fresh, empty U-layer state. */
export function createUiState(): UiState {
  return {
    playback: { frame: 0, playing: false, loop: false },
    selectedShotId: null,
    panel: { open: true, layout: "split", zoom: 1 },
    scroll: 0,
    hoverShotId: null,
    displayModeRequest: null,
    pendingPreview: {},
  };
}

/**
 * Pure reducer for the U-layer subset of actions (play/pause/loop/seek/select/
 * panel/layout/zoom/scroll/hover/display-mode/preview). It ignores any action
 * whose kind is not a U-layer display action, so the router can pass every
 * action through it safely.
 */
export function reduceUiState(state: UiState, action: UiAction): UiState {
  switch (action.kind) {
    case "play":
      return { ...state, playback: { ...state.playback, playing: true } };
    case "pause":
      return { ...state, playback: { ...state.playback, playing: false } };
    case "loop":
      return { ...state, playback: { ...state.playback, loop: action.value === 1 } };
    case "seek":
      return {
        ...state,
        playback: { ...state.playback, frame: action.frame ?? state.playback.frame },
      };
    case "step-frame": {
      const delta = action.value ?? 1;
      return {
        ...state,
        playback: { ...state.playback, frame: Math.max(0, state.playback.frame + delta) },
      };
    }
    case "select-shot":
      return { ...state, selectedShotId: action.shotId ?? null };
    case "toggle-panel":
      return { ...state, panel: { ...state.panel, open: !state.panel.open } };
    case "change-layout":
      return { ...state, panel: { ...state.panel, layout: action.message ?? state.panel.layout } };
    case "zoom":
      return { ...state, panel: { ...state.panel, zoom: action.value ?? state.panel.zoom } };
    case "scroll":
      return { ...state, scroll: action.value ?? state.scroll };
    case "hover":
      return { ...state, hoverShotId: action.shotId ?? null };
    case "request-display-mode":
      return { ...state, displayModeRequest: action.displayMode ?? null };
    case "slider-drag": {
      const key = action.draftKey ?? "slider";
      return { ...state, pendingPreview: { ...state.pendingPreview, [key]: action.draftValue } };
    }
    default:
      return state;
  }
}

/**
 * The U-layer container. A single View owns one store; on
 * `ui/resource-teardown` the View calls {@link UiStateStore.discard}, after
 * which the state is empty and reads return the fresh state without throwing.
 */
export interface UiStateStore {
  getState(): UiState;
  /** Apply a U-layer action; a no-op once discarded. */
  apply(action: UiAction): UiState;
  /** `ui/resource-teardown` equivalent: clear the container (never throws). */
  discard(): void;
  isDiscarded(): boolean;
}

/** Create an empty U-layer store. */
export function createUiStateStore(): UiStateStore {
  let state = createUiState();
  let discarded = false;

  return {
    getState(): UiState {
      return state;
    },
    apply(action: UiAction): UiState {
      if (!discarded) {
        state = reduceUiState(state, action);
      }
      return state;
    },
    discard(): void {
      state = createUiState();
      discarded = true;
    },
    isDiscarded(): boolean {
      return discarded;
    },
  };
}
