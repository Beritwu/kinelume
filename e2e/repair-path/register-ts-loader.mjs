// N10-03-e2e-repair-path-test — registers the TypeScript resolver hook.
//
// `node --import` only evaluates a module; hooks must be installed through
// `module.register`. This shim installs `ts-resolve-loader.mjs` so the repair
// path suite can load the workspace's TypeScript sources (N07 Repair / N02
// Project Store / N06 Verifier) directly, in the same process that drives the
// MCP server child process.
import { register } from "node:module";

register("./ts-resolve-loader.mjs", import.meta.url);
