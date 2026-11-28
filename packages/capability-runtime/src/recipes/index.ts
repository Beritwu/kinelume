// @motion/capability-runtime/recipes — public entry for the Recipe Retrieval
// Index (N03-05-recipe-retrieval-index).
//
// This submodule is intentionally NOT re-exported from the package root
// aggregate (node doc: 不要修改包根 src/index.ts 的聚合): the root aggregate
// stays limited to `manifest` + `primitives`, and consumers reach this surface
// explicitly via `@motion/capability-runtime/recipes`.
//
// The surface is a single retrieval function pair (`findRecipe` /
// `getRecipeByIdAndRevision`) plus registration/query helpers. There is
// deliberately NO per-recipe named export (e.g. `createProductHeroReveal`):
// Recipes are retrieval DATA, never a `create_*` tool set
// (ARCHITECTURE.md §6 S3; 05-capability-runtime-evaluation.md §4.1).
//
// Downstream consumers: N08 (Gateway exposes `find_recipe` as a single tool),
// N05 (thin-wrap instantiation consumes the N03-03 Pattern reference).

export type {
  RecipeIndexEntry,
  RecipeQuery,
  RecipeRegistrationIssue,
  RecipeRegistrationResult,
} from "./contract.js";
export {
  findRecipe,
  getRecipeByIdAndRevision,
  listRecipeIds,
  listRecipeRevisions,
  registerRecipes,
  resetRecipeIndex,
} from "./registry.js";
export { BUILTIN_RECIPES, recipeContentRef, registerBuiltinRecipes } from "./builtin-recipes.js";
