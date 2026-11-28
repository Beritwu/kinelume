// M5-01 (RA-21) — native procedural art algorithm renderers.
//
// Each renderer is a pure React/SVG function of `(props, frame, fps, rng)`. The
// host registers them as `FrameComponent`s in `../vcg-components/index.ts`.

export { renderVcgCelAnime } from "./cel-anime.js";
export { renderVcgArtDeco } from "./art-deco.js";
export { renderVcgUkiyoE } from "./ukiyo-e.js";
