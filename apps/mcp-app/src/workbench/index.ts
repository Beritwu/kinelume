// FP18-mcp-app-workbench-ui — public entry for the read-only Workbench projection.
//
// The Workbench composes the existing MVP View with a read-only projection of Core
// status/shots/evidence/findings (this package) and the app-only
// getProjection/switchRevision/adjustParameter operations, which the production
// composition root binds to Core over the ONE existing JSON-RPC channel. It adds no
// model-visible tool and no second channel (`AI-02`/`AI-03`/`AI-04`).
export * from "./projection.js";
export * from "./operations.js";
export * from "./refresh.js";
export * from "./render.js";
export * from "./workbench.js";
export * from "./director.js";
export * from "./asset-library.js";
