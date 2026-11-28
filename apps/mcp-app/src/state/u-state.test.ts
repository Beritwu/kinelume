// N08-03-ups-state-model — §10.2 U-layer discard test (R-U1).
//
// Simulates the `ui/resource-teardown` equivalent and asserts the U-layer
// container is fully cleared and never throws.
import { describe, expect, it } from "vitest";

import { createUiState, createUiStateStore, reduceUiState } from "./u-state.js";

describe("N08-03 §10.2 U-layer container is discardable (R-U1)", () => {
  it("discard clears every R-U1 field and does not throw", () => {
    const store = createUiStateStore();
    store.apply({ kind: "play" });
    store.apply({ kind: "seek", frame: 42 });
    store.apply({ kind: "select-shot", shotId: "shot-9" });
    store.apply({ kind: "zoom", value: 2.5 });
    store.apply({ kind: "scroll", value: 120 });
    store.apply({ kind: "hover", shotId: "shot-3" });
    store.apply({ kind: "request-display-mode", displayMode: "fullscreen" });
    store.apply({ kind: "slider-drag", draftKey: "durationFrames", draftValue: 999 });

    expect(store.getState().playback.frame).toBe(42);
    expect(store.getState().selectedShotId).toBe("shot-9");

    expect(() => store.discard()).not.toThrow();
    expect(store.isDiscarded()).toBe(true);
    expect(store.getState()).toEqual(createUiState());
  });

  it("applying after teardown is a no-op and never throws", () => {
    const store = createUiStateStore();
    store.discard();
    expect(() => store.apply({ kind: "play" })).not.toThrow();
    expect(store.getState()).toEqual(createUiState());
  });

  it("the container holds exactly the R-U1 fields", () => {
    expect(Object.keys(createUiState()).sort()).toEqual(
      [
        "displayModeRequest",
        "hoverShotId",
        "panel",
        "pendingPreview",
        "playback",
        "scroll",
        "selectedShotId",
      ].sort(),
    );
  });

  it("reduceUiState only mutates display state", () => {
    const state = reduceUiState(createUiState(), {
      kind: "slider-drag",
      draftKey: "durationFrames",
      draftValue: 120,
    });
    expect(state.pendingPreview).toEqual({ durationFrames: 120 });
    expect(state.selectedShotId).toBeNull();
  });
});
