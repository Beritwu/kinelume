// FP31 cost governance — local CLI TypeScript resolver registration.
//
// `node --import` only evaluates a module; hooks must be installed through
// `module.register`. This shim installs `resolve-ts-hook.mjs` so the CLI entry
// (main.ts) can load the workspace's TypeScript sources directly, in the same
// shape the N10 e2e suites use.
import { register } from "node:module";

register("./resolve-ts-hook.mjs", import.meta.url);
