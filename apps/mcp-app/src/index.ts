// @motion/mcp-app public entry.
//
// N08-03-ups-state-model: the View exposes the U/S/P state model — the U-layer
// container, the executable `classifyAction` decision procedure and the runtime
// router (see ./state/index.js). UI state changes never reach a Core Command.
//
// N08-04-mcp-app-ui-view: the package also exposes the single-iframe MCP App UI
// View — the five Round 2 MVP panels over one shared state tree, one JSON-RPC
// connection, a complete CSP (incl. `connect-src`) and untrusted-content
// hardening (see ./view/index.js). AI-03 / I-6.
export * from "./state/index.js";
export * from "./view/index.js";

// FP18-mcp-app-workbench-ui: the read-only Workbench projection over the single View
// (Core status/shots/evidence/findings) plus the app-only getProjection /
// switchRevision / adjustParameter operations. No new model-visible tool; no second
// iframe or JSON-RPC channel (`AI-02`/`AI-03`/`AI-04`).
export * from "./workbench/index.js";
