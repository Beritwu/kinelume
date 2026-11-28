// N10-02-e2e-happy-path-test — registers the TypeScript resolver hook.
//
// `node --import` only evaluates a module; hooks must be installed through
// `module.register`. This shim installs `ts-resolve-loader.mjs` so a plain Node
// child process can load the workspace's TypeScript sources.
import { register } from "node:module";

register("./ts-resolve-loader.mjs", import.meta.url);
