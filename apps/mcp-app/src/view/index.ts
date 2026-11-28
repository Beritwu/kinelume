// N08-04-mcp-app-ui-view — public entry for the single MCP App UI View.
//
// The View is composed of: the complete CSP (`csp.ts`), the untrusted-content
// hardening (`escape.ts`), the tool-name guards (`tools.ts`), the single JSON-RPC
// connection (`connection.ts`), the five MVP panels (`panels.ts`), the
// single-iframe document (`document.ts`) and the `createMvpView` wiring
// (`view.ts`) that drives interactions through the N08-03 U/S/P state model.
export * from "./csp.js";
export * from "./escape.js";
export * from "./tools.js";
export * from "./connection.js";
export * from "./panels.js";
export * from "./document.js";
export * from "./view.js";
