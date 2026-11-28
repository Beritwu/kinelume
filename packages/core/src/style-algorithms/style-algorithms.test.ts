import { describe, expect, it } from "vitest";

import {
  ART_STYLE_ALGORITHM_IDS,
  ART_STYLE_VARIANT_IDS,
  BUILTIN_ART_STYLE_VARIANTS,
  assertArtStyleParams,
  assertBuiltinArtStyleVariantsValid,
  getArtStyleVariant,
  listArtStyleVariants,
  validateArtPalette,
  validateArtStyleParams,
} from "./index.js";

const CEL_ANIME = {
  title: "NEON VELOCITY",
  subtitle: "CYBER SUNSET // 1986",
  palette: {
    skyTop: "#2b1055",
    skyBottom: "#ff6b9d",
    ink: "#12041f",
    accent: "#ff2e88",
    highlight: "#ffe66d",
    shadow: "#4a044e",
  },
  motif: "speedlines",
  particleCount: 48,
  tempo: 1.2,
  halationIntensity: 0.55,
} as const;

const ART_DECO = {
  title: "THE GREAT GATSBY",
  subtitle: "LONG ISLAND · 1926",
  palette: {
    backdrop: "#0b0b10",
    gold: "#d4af37",
    brass: "#8c6d1f",
    accent: "#f5e6a8",
    ink: "#05050a",
  },
  rayCount: 36,
  archLayers: 5,
  sheenSpeed: 1.1,
  tempo: 1,
} as const;

const UKIYO_E = {
  title: "THE GREAT WAVE",
  subtitle: "OFF KANAGAWA",
  hankoText: "波",
  palette: {
    paper: "#f4e4c1",
    indigo: "#1b3a5c",
    prussian: "#0f2a44",
    foam: "#f8f4e6",
    sun: "#e8c07d",
    vermilion: "#c1352a",
    ink: "#14212e",
  },
  waveLayers: 5,
  sunElevation: 22,
  tempo: 1,
  paperGrain: 0.5,
} as const;

describe("M5-01 — native art style pure-data contracts (RA-21)", () => {
  it("validates well-formed data for all three algorithms", () => {
    expect(validateArtStyleParams("vcg.art.cel-anime", CEL_ANIME).valid).toBe(true);
    expect(validateArtStyleParams("vcg.art.art-deco", ART_DECO).valid).toBe(true);
    expect(validateArtStyleParams("vcg.art.ukiyo-e", UKIYO_E).valid).toBe(true);
    expect(() => assertBuiltinArtStyleVariantsValid()).not.toThrow();
  });

  it("exposes two distinct pure-data variants per algorithm (6 total)", () => {
    expect(BUILTIN_ART_STYLE_VARIANTS).toHaveLength(6);
    expect(new Set(ART_STYLE_VARIANT_IDS).size).toBe(6);
    for (const algorithmId of ART_STYLE_ALGORITHM_IDS) {
      const variants = listArtStyleVariants(algorithmId);
      expect(variants, algorithmId).toHaveLength(2);
      expect(variants[0]?.id).not.toBe(variants[1]?.id);
      expect(
        JSON.stringify(variants[0]?.data),
        `${algorithmId} variants must be distinct data`,
      ).not.toBe(JSON.stringify(variants[1]?.data));
      for (const variant of variants) {
        expect(validateArtStyleParams(algorithmId, variant.data).valid).toBe(true);
      }
    }
    expect(listArtStyleVariants()).toHaveLength(6);
    expect(getArtStyleVariant("cel-anime.cyber-sunset")?.algorithmId).toBe("vcg.art.cel-anime");
    expect(getArtStyleVariant("ukiyo-e.autumn-fuji")?.algorithmId).toBe("vcg.art.ukiyo-e");
    expect(getArtStyleVariant("art-deco.unknown")).toBeUndefined();
  });

  it("rejects unknown algorithms and non-object payloads fail-closed", () => {
    expect(validateArtStyleParams("vcg.art.unknown", CEL_ANIME).valid).toBe(false);
    expect(validateArtStyleParams("vcg.art.cel-anime", null).valid).toBe(false);
    expect(validateArtStyleParams("vcg.art.cel-anime", []).valid).toBe(false);
    expect(validateArtPalette("vcg.art.unknown", {}).valid).toBe(false);
  });

  it("rejects unknown top-level keys with an exact path", () => {
    const withExtra = { ...CEL_ANIME, waves: [] };
    const result = validateArtStyleParams("vcg.art.cel-anime", withExtra);
    expect(result.valid).toBe(false);
    expect(result.issues.map((issue) => issue.path)).toContain("waves");
    expect(result.issues.map((issue) => issue.code)).toContain("ART_STYLE_UNKNOWN_KEY");
  });

  it("rejects unknown palette keys fail-closed for every algorithm", () => {
    for (const [algorithmId, data] of [
      ["vcg.art.cel-anime", CEL_ANIME],
      ["vcg.art.art-deco", ART_DECO],
      ["vcg.art.ukiyo-e", UKIYO_E],
    ] as const) {
      const withExtra = {
        ...data,
        palette: { ...data.palette, ultraviolet: "#ff00ff" },
      };
      const result = validateArtStyleParams(algorithmId, withExtra);
      expect(result.valid, algorithmId).toBe(false);
      expect(result.issues.map((issue) => issue.path)).toContain("palette.ultraviolet");
      expect(validateArtPalette(algorithmId, withExtra.palette).valid).toBe(false);
    }
  });

  it("rejects missing required fields, bad enums, bad colors and out-of-range numbers", () => {
    const missingTitle = { ...CEL_ANIME, title: "" };
    expect(validateArtStyleParams("vcg.art.cel-anime", missingTitle).valid).toBe(false);

    const badMotif = { ...CEL_ANIME, motif: "confetti" };
    const motifResult = validateArtStyleParams("vcg.art.cel-anime", badMotif);
    expect(motifResult.valid).toBe(false);
    expect(motifResult.issues.map((issue) => issue.code)).toContain("ART_STYLE_ENUM");

    const badColor = {
      ...CEL_ANIME,
      palette: { ...CEL_ANIME.palette, accent: "rgb(255, 0, 0)" },
    };
    expect(validateArtStyleParams("vcg.art.cel-anime", badColor).valid).toBe(false);

    expect(
      validateArtStyleParams("vcg.art.cel-anime", { ...CEL_ANIME, particleCount: 4.5 }).valid,
    ).toBe(false);
    expect(validateArtStyleParams("vcg.art.cel-anime", { ...CEL_ANIME, tempo: 9 }).valid).toBe(
      false,
    );
    expect(validateArtStyleParams("vcg.art.art-deco", { ...ART_DECO, archLayers: 1 }).valid).toBe(
      false,
    );
    expect(validateArtStyleParams("vcg.art.ukiyo-e", { ...UKIYO_E, sunElevation: 120 }).valid).toBe(
      false,
    );
    expect(
      validateArtStyleParams("vcg.art.ukiyo-e", { ...UKIYO_E, hankoText: "波".repeat(9) }).valid,
    ).toBe(false);
  });

  it("rejects unsafe copy and asserts typed data or throws", () => {
    const scriptTitle = { ...ART_DECO, title: "<script>alert(1)</script>" };
    const unsafe = validateArtStyleParams("vcg.art.art-deco", scriptTitle);
    expect(unsafe.valid).toBe(false);
    expect(unsafe.issues.some((issue) => issue.code === "ART_STYLE_TEXT")).toBe(true);

    expect(() => assertArtStyleParams("vcg.art.art-deco", ART_DECO)).not.toThrow();
    expect(() => assertArtStyleParams("vcg.art.art-deco", { ...ART_DECO, rayCount: 0 })).toThrow(
      /ART_STYLE_PARAM_INVALID/,
    );
  });
});
