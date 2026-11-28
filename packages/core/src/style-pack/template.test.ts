import { describe, expect, it } from "vitest";
import {
  BUILTIN_STYLE_PACKS,
  instantiateStylePack,
  listStylePackTemplateSlots,
  validateStylePackManifest,
} from "./index.js";

describe("native template adaptation", () => {
  it.each(BUILTIN_STYLE_PACKS)(
    "personalizes $id while preserving its original choreography",
    (pack) => {
      expect(instantiateStylePack(pack)).toEqual(pack.starterCapabilities);
      expect(listStylePackTemplateSlots(pack).map((slot) => slot.id)).toEqual([
        "headline",
        "subhead",
      ]);
      const values = { headline: "New product", subhead: "Available in November" };
      const options = { values, palette: { accent: "#f91177", text: "#eeffff" } };
      const personalized = instantiateStylePack(pack, options);
      expect(personalized.map((p) => p.capabilityId)).toEqual(
        pack.starterCapabilities.map((p) => p.capabilityId),
      );
      expect(personalized.find((p) => p.capabilityId === "vcg.type.kinetic")?.params).toMatchObject(
        { ...values, color: options.palette.text },
      );
      const intro = instantiateStylePack(pack, { ...options, template: "intro" });
      const outro = instantiateStylePack(pack, { ...options, template: "outro" });
      expect(intro.map((p) => p.capabilityId)).toEqual([
        "vcg.vector.path-morph",
        "vcg.type.kinetic",
      ]);
      expect(intro[0]?.params).toMatchObject({ strokeColor: options.palette.accent });
      expect(intro[1]?.params).toMatchObject({ ...values, align: "left" });
      expect(outro.map((p) => p.capabilityId)).toEqual(["vcg.type.kinetic"]);
      expect(outro[0]?.params).toMatchObject({ ...values, align: "center" });
      expect(instantiateStylePack(pack)).toEqual(pack.starterCapabilities);
    },
  );

  it("allows template authors to define bookend defaults and rejects invalid inputs", () => {
    const pack = {
      ...BUILTIN_STYLE_PACKS[0]!,
      templateCopy: { outro: { headline: "Find us in store" } },
    };
    expect(validateStylePackManifest(pack).valid).toBe(true);
    expect(instantiateStylePack(pack, { template: "outro" })[0]?.params["headline"]).toBe(
      "Find us in store",
    );
    expect(() => instantiateStylePack(pack, { values: { headilne: "Typo" } } as never)).toThrow();
    expect(() => instantiateStylePack(pack, { values: { headline: "a".repeat(501) } })).toThrow();
    expect(() => instantiateStylePack(pack, { palette: { text: "not-a-color" } })).toThrow();
    expect(() => instantiateStylePack(pack, { fontAssetHash: "file:///font.woff2" })).toThrow();
    expect(() =>
      instantiateStylePack(pack, { logoAssetHash: "https://example.com/logo.png" }),
    ).toThrow();
    expect(
      validateStylePackManifest({ ...pack, templateCopy: { outro: { html: "<p/>" } } }).valid,
    ).toBe(false);
  });

  it("replaces the authored palette in chart series without changing their data", () => {
    const pack = BUILTIN_STYLE_PACKS.find((candidate) => candidate.id === "sp-02-data-explainer")!;
    const chart = instantiateStylePack(pack, { palette: { primary: "#e20077" } }).find(
      (layer) => layer.capabilityId === "vcg.chart.animated",
    );
    expect(chart?.params["series"]).toEqual([
      { name: "ARR ($M)", values: [28, 44, 63, 92], color: "#e20077" },
    ]);
  });
});
