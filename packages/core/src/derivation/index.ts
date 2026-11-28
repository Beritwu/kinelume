// @motion/core/derivation — FP29-derivatives-license-binding public surface.
//
// `deriveAsset`, the frozen recipe registry and the `DerivationRunner` seam
// (ACR-FACTORY-FP29-001 §6 item 1; owner-approved interim ACR-FACTORY-FP29-002
// option B). Not a model-visible tool: derivation is a library/host function; the
// nine-tool surface is unchanged.
export { deriveAsset } from "./derive.js";
export {
  KINOCUT_PUBLICATION_MODULE,
  KINOCUT_PYTHON_ENTRY,
  createIsolatedKinocutLaunchers,
  createIsolatedKinocutRunner,
} from "./isolated-runner.js";
export type { IsolatedKinocutRunnerConfig } from "./isolated-runner.js";
export { DERIVE_ERROR_CODES, DerivationError } from "./errors.js";
export type { DerivationErrorCode } from "./errors.js";
export {
  DERIVATION_RECIPES,
  derivationRecipeIds,
  getDerivationRecipe,
  isDerivationRecipeId,
} from "./recipes.js";
export type {
  DerivationAssetRef,
  DerivationInterval,
  DerivationInvocation,
  DerivationOperation,
  DerivationRecipe,
  DerivationRecord,
  DerivationRunResult,
  DerivationRunner,
  DeriveAssetOptions,
  DeriveAssetRequest,
  DerivedAsset,
} from "./contract.js";
