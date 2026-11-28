// FP29-derivatives-license-binding — the frozen derivation recipe registry
// (ACR-FACTORY-FP29-001 §6 item 1; owner-approved interim ACR-FACTORY-FP29-002
// option B, 2026-10-17).
//
// The recipe set contains EXACTLY the conversions that passed the pre-registered
// kinocut spike (`docs/construction/VM-FACTORY-001/FP29-spike/RESULTS.md`):
//   * `video.format.mp4`   — reachable, DETERMINISTIC.
//   * `audio.extract.wav`  — reachable, DETERMINISTIC.
//   * `video.format.webm`  — reachable, NONDETERMINISTIC (flag recorded).
// The alpha recipe is EXCLUDED (no kinocut operation exposes an alpha parameter)
// and font subsetting is EXCLUDED (absent from kinocut, ACR-mandated). There is
// deliberately no open-ended "format" parameter: every recipe is a fixed, typed
// conversion, so a caller can never smuggle an arbitrary decoder request.
import type { DerivationRecipe } from "./contract.js";

/** The frozen recipe set (see the module header). */
export const DERIVATION_RECIPES: Readonly<Record<string, DerivationRecipe>> = Object.freeze({
  "video.format.mp4": Object.freeze({
    id: "video.format.mp4",
    operation: "convert",
    format: "mp4",
    quality: "high",
    outputKind: "video",
    outputMediaType: "video/mp4",
    extension: "mp4",
    deterministic: true,
  } satisfies DerivationRecipe),
  "audio.extract.wav": Object.freeze({
    id: "audio.extract.wav",
    operation: "extract-audio",
    format: "wav",
    outputKind: "audio",
    outputMediaType: "audio/wav",
    extension: "wav",
    deterministic: true,
  } satisfies DerivationRecipe),
  "video.format.webm": Object.freeze({
    id: "video.format.webm",
    operation: "convert",
    format: "webm",
    quality: "high",
    outputKind: "video",
    outputMediaType: "video/webm",
    extension: "webm",
    deterministic: false,
  } satisfies DerivationRecipe),
});

/** True when `id` is one of the frozen recipe ids. */
export function isDerivationRecipeId(id: unknown): id is string {
  return typeof id === "string" && Object.prototype.hasOwnProperty.call(DERIVATION_RECIPES, id);
}

/** The recipe for `id`, or `null` when `id` is not a frozen recipe. */
export function getDerivationRecipe(id: string): DerivationRecipe | null {
  if (!isDerivationRecipeId(id)) return null;
  return DERIVATION_RECIPES[id] ?? null;
}

/** All frozen recipe ids, for diagnostics and tests. */
export function derivationRecipeIds(): readonly string[] {
  return Object.keys(DERIVATION_RECIPES);
}
