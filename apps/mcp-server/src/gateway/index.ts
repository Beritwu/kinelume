// N08-02-gateway-command-translation + N08-03-ups-state-model — gateway surface.
//
// The thin gateway consists of the unified error envelope, the translation layer
// that maps the 9 frozen V1 tools onto the Core Agent Facade (N08-02), the S-layer
// session projection (N08-03 §6.2) and the R-P4 committed-input guard + P-layer
// sink (N08-03 §6.4/§6.6). It holds no Project truth and performs no business
// derivation (ACR-002 ruling point 4).
export * from "./errors.js";
export * from "./translate/index.js";
export * from "./session/index.js";
export * from "./routing/index.js";
