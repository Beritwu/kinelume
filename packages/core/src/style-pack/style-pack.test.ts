import { describe, expect, it } from "vitest";

import {
  BUILTIN_STYLE_PACKS,
  StylePackValidationError,
  assertValidStylePackManifest,
  getStylePackById,
  listBuiltinStylePacks,
  resolveStylePackStatus,
  searchStylePacks,
  validateStylePackManifest,
} from "./index.js";
import { VCG_COMPONENT_IDS } from "../frame-component/vcg-components.js";

describe("ACR-PACK-SCHEMA-002 — @motion/core/style-pack", () => {
  it("validates and exposes the 16 certified built-in Style Packs covering all 12 vcg.* operators", () => {
    const packs = listBuiltinStylePacks();
    expect(packs.map((p) => p.id)).toEqual([
      "sp-01-tech-glass",
      "sp-02-data-explainer",
      "sp-03-liquid-brand",
      "sp-04-illustrated-paper",
      "sp-05-natural-pond",
      "sp-06-product-3d-pbr",
      "sp-07-dev-terminal-walkthrough",
      "sp-08-swiss-international",
      "sp-09-neobrutalist-pop",
      "sp-10-cyberpunk-neon",
      "sp-11-vox-archival-collage",
      "sp-12-mathematical-manim",
      "sp-13-kurzgesagt-cosmos",
      "sp-14-luxury-monolith",
      "sp-15-risograph-zine",
      "sp-16-system-architecture",
    ]);
    const usedStarters = new Set<string>();
    for (const pack of packs) {
      expect(validateStylePackManifest(pack).valid).toBe(true);
      expect(getStylePackById(pack.id)).toBe(pack);
      for (const s of pack.starterCapabilities) {
        usedStarters.add(s.capabilityId);
      }
      // Every UI control in `pack.controls` must target a capability present in `starterCapabilities`
      for (const ctrl of pack.controls) {
        expect(
          pack.starterCapabilities.some((s) => s.capabilityId === ctrl.capabilityId),
          `${pack.id} control ${ctrl.id} -> ${ctrl.capabilityId}`,
        ).toBe(true);
      }
    }
    // Every single one of the 12 Mainline B `vcg.*` operators is utilized across the Style Library!
    // M5-01 adds three standalone native art algorithms (`vcg.art.*`) whose looks
    // are pure-data variants rather than Style Pack starters, so they are exempt.
    for (const vcgId of VCG_COMPONENT_IDS) {
      if (vcgId.startsWith("vcg.art.")) continue;
      expect(usedStarters.has(vcgId), `missing starter coverage for ${vcgId}`).toBe(true);
    }
  });

  it("supports deterministic searchStylePacks filtering by tier, tag, capabilityId, and free-text", () => {
    expect(searchStylePacks({ tier: "community" }).every((p) => p.tier === "community")).toBe(true);
    expect(searchStylePacks({ tier: "pro" }).every((p) => p.tier === "pro")).toBe(true);
    expect(searchStylePacks({ tag: "manim" }).map((p) => p.id)).toEqual([
      "sp-12-mathematical-manim",
    ]);
    expect(searchStylePacks({ capabilityId: "vcg.material.pbr-surface" }).map((p) => p.id)).toEqual(
      ["sp-06-product-3d-pbr", "sp-14-luxury-monolith"],
    );
    expect(searchStylePacks({ query: "risograph" }).map((p) => p.id)).toEqual([
      "sp-15-risograph-zine",
    ]);
    expect(searchStylePacks({ query: "archival" }).map((p) => p.id)).toEqual([
      "sp-11-vox-archival-collage",
    ]);
  });

  it("rejects any executable code field recursively (I-1 / I-2)", () => {
    const base = structuredClone(BUILTIN_STYLE_PACKS[0]) as unknown as Record<string, unknown>;
    base["script"] = "alert(1)";
    const res = validateStylePackManifest(base);
    expect(res.valid).toBe(false);
    expect(res.issues.some((i) => i.code === "STYLE_PACK_CODE_FIELD_FORBIDDEN")).toBe(true);

    const nested = structuredClone(BUILTIN_STYLE_PACKS[0]) as unknown as Record<string, unknown>;
    const starter = (nested["starterCapabilities"] as Record<string, unknown>[])[0]!;
    (starter["params"] as Record<string, unknown>)["eval"] = "1+1";
    const nestedRes = validateStylePackManifest(nested);
    expect(nestedRes.valid).toBe(false);
    expect(nestedRes.issues.some((i) => i.code === "STYLE_PACK_CODE_FIELD_FORBIDDEN")).toBe(true);
  });

  it("rejects external network or data URIs anywhere in a manifest (I-6)", () => {
    const candidate = structuredClone(BUILTIN_STYLE_PACKS[1]) as unknown as Record<string, unknown>;
    candidate["summary"] = "See https://evil.example.com/preview.png";
    const res = validateStylePackManifest(candidate);
    expect(res.valid).toBe(false);
    expect(res.issues.some((i) => i.code === "STYLE_PACK_EXTERNAL_REFERENCE_FORBIDDEN")).toBe(true);
  });

  it("rejects non-CAS preview frame digests and out-of-range control defaults", () => {
    const badHash = structuredClone(BUILTIN_STYLE_PACKS[0]) as unknown as Record<string, unknown>;
    badHash["previewFrames"] = ["not-a-sha256-digest"];
    expect(() => assertValidStylePackManifest(badHash)).toThrow(StylePackValidationError);

    const badSlider = structuredClone(BUILTIN_STYLE_PACKS[0]) as unknown as Record<string, unknown>;
    (badSlider["controls"] as Record<string, unknown>[])[0]!["defaultValue"] = 99999;
    const res = validateStylePackManifest(badSlider);
    expect(res.valid).toBe(false);
    expect(res.issues.some((i) => i.code === "STYLE_PACK_CONTROL_OUT_OF_RANGE")).toBe(true);
  });

  it("resolves missing third-party/pro packs safely without throwing (11 §5.4)", () => {
    const missing = resolveStylePackStatus("sp-99-uninstalled-pro");
    expect(missing.status).toBe("missing-pack");
    if (missing.status === "missing-pack") {
      expect(missing.diagnosticCode).toBe("STYLE_PACK_NOT_INSTALLED");
      expect(missing.fallbackPalette.background).toMatch(/^#[0-9a-fA-F]{6}$/);
    }

    const present = resolveStylePackStatus("sp-02-data-explainer");
    expect(present.status).toBe("available");
  });
});
