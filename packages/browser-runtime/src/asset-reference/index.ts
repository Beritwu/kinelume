// @motion/browser-runtime/asset-reference — public entry for the Asset
// Reference Contract (N04-03). Consumers import via the package subpath
// `@motion/browser-runtime/asset-reference` (see package.json `exports`).
//
// The in-memory mock resolver used by tests lives under ./testing/ and is
// deliberately NOT re-exported here: it is a test fixture, not a production
// implementation.
export type {
  AssetReference,
  AssetResolver,
  AssetResolution,
} from "./contract.js";
export { isValidAssetReference } from "./validation.js";
