// @motion/mcp-server public entry.
//
// N08-01-tool-surface-schema-freeze: the package exposes the frozen, authoritative
// model-visible tool surface (9 family-level, renderer-neutral V1 capabilities as
// narrowed by ACR-002 / N08-01-FIX-01) plus the dependency-free JSON Schema
// validator used to execute it.
//
// N08-02-gateway-command-translation: the package also exposes the thin gateway
// translation layer — `translate_<tool>(input, ctx)` maps each frozen tool to one
// `@motion/core/agent-facade` call, and `callTool` validates + dispatches it with
// a uniform error envelope. The gateway holds no Project truth.
export * from "./tools/index.js";
export * from "./gateway/index.js";
export * from "./security/index.js";

// FP12-measurement-producers: the app-level wiring that binds the measurement
// producer and the per-Shot-revision intent-manifest store (no new tool).
export * from "./measurement/index.js";

// N10-01-e2e-vertical-slice-wiring: the process-level composition root and the
// single stdio/JSON-RPC entry, so downstream N10 nodes and their tests can start
// the assembled runtime without deep-importing `src/`.
export * from "./composition/contract.js";
export * from "./composition/root.js";

// FP18-mcp-app-workbench-ui: the production assembly of the single-iframe Workbench
// View (read-only Core projection + app-only getProjection/switchRevision/
// adjustParameter over the one JSON-RPC channel). It adds no model-visible tool.
export * from "./composition/workbench/index.js";
export * from "./server/jsonrpc.js";
export * from "./server/stdio.js";

// FP15-multimodal-review-image-transport: the bounded image content channel on
// the MCP result path (ACR-FACTORY-C-MM-001), so downstream nodes and tests can
// use the transport without deep-importing `src/`.
export * from "./server/review-image.js";

// FP15 (real-model step): the app-side opencode-go provider wiring (credential
// bootstrap, provider registration, OpenAI chat-completions request/response
// shaping and the session-header transport). It is app-side configuration only
// and adds no model-visible tool.
export * from "./providers/opencode-go.js";

