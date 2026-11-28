// N08-03-ups-state-model — public state entry for the MCP App View.
//
// The View (N08-04) consumes the U-layer container, the `classifyAction`
// function and the runtime router from here; N08-06's state-model regression
// uses the same exports. No renderer name and no Project truth appear in this
// surface.
export * from "./actions.js";
export * from "./classify.js";
export * from "./u-state.js";
export * from "./router.js";
