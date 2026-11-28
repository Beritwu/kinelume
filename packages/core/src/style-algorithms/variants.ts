// M5-01 — six built-in pure-data art style variants (`RA-21`).
//
// Two variants per native art algorithm. Each variant is DATA ONLY: palette,
// motif, geometry counts, tempo and copy are all pure values handed to the same
// host component. Adding another look never touches renderer code.

import type {
  ArtCelAnimeStyleData,
  ArtDecoStyleData,
  ArtStyleAlgorithmId,
  UkiyoEStyleData,
} from "./contract.js";
import { validateArtStyleParams } from "./contract.js";

/** One discriminated pure-data preset for one native art algorithm. */
export type ArtStyleVariant =
  | {
      readonly id: string;
      readonly algorithmId: "vcg.art.cel-anime";
      readonly label: string;
      readonly data: ArtCelAnimeStyleData;
    }
  | {
      readonly id: string;
      readonly algorithmId: "vcg.art.art-deco";
      readonly label: string;
      readonly data: ArtDecoStyleData;
    }
  | {
      readonly id: string;
      readonly algorithmId: "vcg.art.ukiyo-e";
      readonly label: string;
      readonly data: UkiyoEStyleData;
    };

/* ------------------------------------------------------------- cel-anime data */

const CEL_ANIME_CYBER_SUNSET: ArtCelAnimeStyleData = Object.freeze({
  title: "NEON VELOCITY",
  subtitle: "CYBER SUNSET // 1986",
  palette: Object.freeze({
    skyTop: "#2b1055",
    skyBottom: "#ff6b9d",
    ink: "#12041f",
    accent: "#ff2e88",
    highlight: "#ffe66d",
    shadow: "#4a044e",
  }),
  motif: "speedlines",
  particleCount: 48,
  tempo: 1.2,
  halationIntensity: 0.55,
});

const CEL_ANIME_MECHA_DAWN: ArtCelAnimeStyleData = Object.freeze({
  title: "IRON DAWN",
  subtitle: "MECHA DIVISION // PILOT 07",
  palette: Object.freeze({
    skyTop: "#0b1d3a",
    skyBottom: "#f4a259",
    ink: "#0a0f1c",
    accent: "#ff7b00",
    highlight: "#fff3b0",
    shadow: "#1b263b",
  }),
  motif: "sakura",
  particleCount: 36,
  tempo: 0.85,
  halationIntensity: 0.35,
});

/* ------------------------------------------------------------- art-deco data */

const ART_DECO_GATSBY_GOLD: ArtDecoStyleData = Object.freeze({
  title: "THE GREAT GATSBY",
  subtitle: "LONG ISLAND · 1926",
  palette: Object.freeze({
    backdrop: "#0b0b10",
    gold: "#d4af37",
    brass: "#8c6d1f",
    accent: "#f5e6a8",
    ink: "#05050a",
  }),
  rayCount: 36,
  archLayers: 5,
  sheenSpeed: 1.1,
  tempo: 1,
});

const ART_DECO_EMERALD_METROPOLIS: ArtDecoStyleData = Object.freeze({
  title: "METROPOLIS",
  subtitle: "EMERALD CITY · 1927",
  palette: Object.freeze({
    backdrop: "#04140f",
    gold: "#2fbf8f",
    brass: "#146b4c",
    accent: "#a7f3d0",
    ink: "#010805",
  }),
  rayCount: 28,
  archLayers: 4,
  sheenSpeed: 0.8,
  tempo: 0.9,
});

/* -------------------------------------------------------------- ukiyo-e data */

const UKIYO_E_GREAT_WAVE: UkiyoEStyleData = Object.freeze({
  title: "THE GREAT WAVE",
  subtitle: "OFF KANAGAWA",
  hankoText: "波",
  palette: Object.freeze({
    paper: "#f4e4c1",
    indigo: "#1b3a5c",
    prussian: "#0f2a44",
    foam: "#f8f4e6",
    sun: "#e8c07d",
    vermilion: "#c1352a",
    ink: "#14212e",
  }),
  waveLayers: 5,
  sunElevation: 22,
  tempo: 1,
  paperGrain: 0.5,
});

const UKIYO_E_AUTUMN_FUJI: UkiyoEStyleData = Object.freeze({
  title: "AUTUMN FUJI",
  subtitle: "MT. FUJI AT DUSK",
  hankoText: "富",
  palette: Object.freeze({
    paper: "#f7ecd0",
    indigo: "#2c4a6e",
    prussian: "#1e3550",
    foam: "#fdf8ec",
    sun: "#d97742",
    vermilion: "#b23a2c",
    ink: "#1a2430",
  }),
  waveLayers: 3,
  sunElevation: 48,
  tempo: 0.7,
  paperGrain: 0.65,
});

/** All six built-in pure-data art style variants, in stable algorithm order. */
export const BUILTIN_ART_STYLE_VARIANTS: readonly ArtStyleVariant[] = Object.freeze([
  Object.freeze({
    id: "cel-anime.cyber-sunset",
    algorithmId: "vcg.art.cel-anime",
    label: "Cyber Sunset",
    data: CEL_ANIME_CYBER_SUNSET,
  }),
  Object.freeze({
    id: "cel-anime.mecha-dawn",
    algorithmId: "vcg.art.cel-anime",
    label: "Mecha Dawn",
    data: CEL_ANIME_MECHA_DAWN,
  }),
  Object.freeze({
    id: "art-deco.gatsby-gold",
    algorithmId: "vcg.art.art-deco",
    label: "Gatsby Gold",
    data: ART_DECO_GATSBY_GOLD,
  }),
  Object.freeze({
    id: "art-deco.emerald-metropolis",
    algorithmId: "vcg.art.art-deco",
    label: "Emerald Metropolis",
    data: ART_DECO_EMERALD_METROPOLIS,
  }),
  Object.freeze({
    id: "ukiyo-e.great-wave",
    algorithmId: "vcg.art.ukiyo-e",
    label: "Great Wave",
    data: UKIYO_E_GREAT_WAVE,
  }),
  Object.freeze({
    id: "ukiyo-e.autumn-fuji",
    algorithmId: "vcg.art.ukiyo-e",
    label: "Autumn Fuji",
    data: UKIYO_E_AUTUMN_FUJI,
  }),
]);

/** Stable ids of every built-in art style variant. */
export const ART_STYLE_VARIANT_IDS: readonly string[] = Object.freeze(
  BUILTIN_ART_STYLE_VARIANTS.map((variant) => variant.id),
);

const VARIANTS_BY_ID: ReadonlyMap<string, ArtStyleVariant> = new Map(
  BUILTIN_ART_STYLE_VARIANTS.map((variant) => [variant.id, variant]),
);

/** Look up one built-in variant by id, or `undefined` when unknown. */
export function getArtStyleVariant(id: string): ArtStyleVariant | undefined {
  return VARIANTS_BY_ID.get(id);
}

/** List built-in variants, optionally filtered to one algorithm. */
export function listArtStyleVariants(
  algorithmId?: ArtStyleAlgorithmId,
): readonly ArtStyleVariant[] {
  if (algorithmId === undefined) {
    return BUILTIN_ART_STYLE_VARIANTS;
  }
  return Object.freeze(
    BUILTIN_ART_STYLE_VARIANTS.filter((variant) => variant.algorithmId === algorithmId),
  );
}

/** Fail-closed assertion that every shipped variant satisfies its closed schema. */
export function assertBuiltinArtStyleVariantsValid(): void {
  for (const variant of BUILTIN_ART_STYLE_VARIANTS) {
    const result = validateArtStyleParams(variant.algorithmId, variant.data);
    if (!result.valid) {
      const detail = result.issues
        .map((issue) => `${issue.path} (${issue.code}): ${issue.message}`)
        .join("; ");
      throw new Error(`BUILTIN_ART_STYLE_VARIANT_INVALID [${variant.id}]: ${detail}`);
    }
  }
}
