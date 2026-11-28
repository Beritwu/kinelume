// N08-03-ups-state-model — §10.5 / §10.6 router behavior tests.
//
// Covers R-U2 (frequency discipline: high-frequency gestures emit no command
// until an apply), the "UI state change produces no Project revision" assertion
// (UI actions never reach the project sink), and the R-M1/R-M2 conversational
// channel orthogonality.
import { describe, expect, it, vi } from "vitest";

import { ACTION_KINDS, type ToolInvocation } from "./actions.js";
import { createRouter, RouterError, type UiMessage } from "./router.js";

function createRecorder() {
  const commands: ToolInvocation[] = [];
  const messages: UiMessage[] = [];
  const displayModes: string[] = [];
  const applyProject = vi.fn(async (invocation: ToolInvocation) => {
    commands.push(invocation);
    return { ok: true };
  });
  return {
    commands,
    messages,
    displayModes,
    applyProject,
    sinks: {
      applyProject,
      sendMessage: (message: UiMessage) => messages.push(message),
      requestDisplayMode: (mode: string) => displayModes.push(mode),
    },
  };
}

describe("N08-03 §10.5 / AC5 R-U2 frequency discipline", () => {
  it("10 high-frequency slider updates emit 0 commands; one apply emits exactly 1", async () => {
    const recorder = createRecorder();
    const router = createRouter(recorder.sinks);

    router.beginGesture("slider-drag");
    for (let tick = 1; tick <= 10; tick += 1) {
      router.updateGesture(tick);
    }
    expect(recorder.applyProject).not.toHaveBeenCalled();
    expect(router.snapshot().commandCount).toBe(0);
    expect(router.snapshot().overlay).toEqual({ "slider-drag": 10 });

    const applied = await router.endGesture({
      kind: "slider-apply",
      invocation: { tool: "camera_move", input: { direction: "push", durationFrames: 30 } },
    });
    expect(applied).toMatchObject({ layer: "P", commandEmitted: true });
    expect(recorder.applyProject).toHaveBeenCalledTimes(1);
    expect(router.snapshot().commandCount).toBe(1);
  });

  it("a pure frame scrub is U: 10 updates and an apply emit 0 commands", async () => {
    const recorder = createRecorder();
    const router = createRouter(recorder.sinks);

    router.beginGesture("seek");
    for (let tick = 0; tick <= 9; tick += 1) {
      router.updateGesture(tick);
    }
    await router.endGesture({ kind: "seek", frame: 9 });
    expect(recorder.applyProject).not.toHaveBeenCalled();
    expect(router.snapshot().commandCount).toBe(0);
    expect(router.snapshot().uiState.playback.frame).toBe(9);
  });

  it("updateGesture without beginGesture fails closed", () => {
    const router = createRouter(createRecorder().sinks);
    expect(() => router.updateGesture(1)).toThrow(RouterError);
  });
});

describe("N08-03 §10.6 UI state changes produce no Project revision", () => {
  it("dispatching every U-layer action never reaches the project sink", async () => {
    const recorder = createRecorder();
    const router = createRouter(recorder.sinks);

    const uKinds = ACTION_KINDS.filter((kind) =>
      [
        "play",
        "pause",
        "loop",
        "seek",
        "frame-readout",
        "step-frame",
        "select-shot",
        "toggle-panel",
        "change-layout",
        "zoom",
        "scroll",
        "hover",
        "show-errors",
        "show-render-progress",
      ].includes(kind),
    );
    for (const kind of uKinds) {
      const result = await router.dispatch({ kind });
      expect(result.commandEmitted).toBe(false);
    }
    expect(recorder.applyProject).not.toHaveBeenCalled();
    expect(router.snapshot().commandCount).toBe(0);
  });

  it("a display-mode request (H) produces no revision and is not a Core Command", async () => {
    const recorder = createRecorder();
    const router = createRouter(recorder.sinks);
    const result = await router.dispatch({ kind: "request-display-mode", displayMode: "pip" });
    expect(result).toMatchObject({ layer: "H", commandEmitted: false });
    expect(recorder.displayModes).toEqual(["pip"]);
    expect(recorder.applyProject).not.toHaveBeenCalled();
    expect(router.snapshot().uiState.displayModeRequest).toBe("pip");
  });
});

describe("N08-03 P/M channel routing", () => {
  it("a P action forwards its explicit invocation verbatim exactly once", async () => {
    const recorder = createRecorder();
    const router = createRouter(recorder.sinks);
    const invocation: ToolInvocation = {
      tool: "render",
      input: { targetRef: "shot:s1", mode: "export" },
    };
    const result = await router.dispatch({ kind: "render-export-trigger", invocation });
    expect(result).toMatchObject({ layer: "P", commandEmitted: true });
    expect(recorder.commands).toEqual([invocation]);
    expect(router.snapshot().commandCount).toBe(1);
  });

  it("a P action without an invocation fails closed (no invented command)", async () => {
    const router = createRouter(createRecorder().sinks);
    await expect(router.dispatch({ kind: "shot-add" })).rejects.toThrow(RouterError);
  });

  it("M channels neither write U nor P (R-M1)", async () => {
    const recorder = createRecorder();
    const router = createRouter(recorder.sinks);
    const before = router.snapshot().uiState;

    const repair = await router.dispatch({ kind: "repair-feedback", message: "fix contrast" });
    const sync = await router.dispatch({ kind: "sync-model-context", message: "preview on" });

    expect(repair).toMatchObject({ layer: "M", commandEmitted: false });
    expect(sync).toMatchObject({ layer: "M", commandEmitted: false });
    expect(recorder.messages.map((message) => message.text)).toEqual([
      "fix contrast",
      "preview on",
    ]);
    expect(recorder.applyProject).not.toHaveBeenCalled();
    expect(router.snapshot().uiState).toEqual(before);
  });

  it("discardUi clears the U container after teardown", async () => {
    const router = createRouter(createRecorder().sinks);
    await router.dispatch({ kind: "play" });
    expect(router.snapshot().uiState.playback.playing).toBe(true);
    router.discardUi();
    expect(router.snapshot().uiDiscarded).toBe(true);
    expect(router.snapshot().uiState.playback.playing).toBe(false);
  });
});
