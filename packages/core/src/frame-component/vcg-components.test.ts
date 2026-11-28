import { describe, expect, it } from "vitest";

import {
  VCG_COMPONENT_IDS,
  VCG_COMPONENT_PACK,
  assertVcgComponentParams,
  isVcgComponentId,
  validateVcgComponentParams,
} from "./index.js";

describe("ACR-HOST-COMPOSITE-001 — @motion/core/frame-component vcg.* contracts", () => {
  it("exposes all registered Mainline B vcg.* operators with matching pack metadata", () => {
    expect([...VCG_COMPONENT_IDS]).toEqual([
      "vcg.vector.path-morph",
      "vcg.type.kinetic",
      "vcg.chart.animated",
      "vcg.ui.showcase",
      "vcg.sdf.field2d",
      "vcg.material.glass",
      "vcg.material.liquid-sdf",
      "vcg.post.cinematic-chain",
      "vcg.paper.illustrated",
      "vcg.particle.analytic2d",
      "vcg.water.surface",
      "vcg.material.pbr-surface",
      "vcg.character.rig",
      "vcg.vector.scene",
      "vcg.art.cel-anime",
      "vcg.art.art-deco",
      "vcg.art.ukiyo-e",
    ]);
    expect(VCG_COMPONENT_PACK.components.map((c) => c.id)).toEqual([...VCG_COMPONENT_IDS]);
    for (const id of VCG_COMPONENT_IDS) {
      expect(isVcgComponentId(id)).toBe(true);
    }
    expect(isVcgComponentId("vcg.unknown")).toBe(false);
  });

  it("validates well-formed parameters across all four Phase 2A operators", () => {
    expect(
      validateVcgComponentParams("vcg.vector.path-morph", {
        width: 400,
        height: 400,
        x: 40,
        y: 60,
        zIndex: 2,
        opacity: 0.9,
        blendMode: "screen",
        fromShape: "circle",
        toShape: "diamond",
        fromFill: "#38bdf8",
        toFill: "#a855f7",
        trimStart: 0.1,
        trimEnd: 0.95,
      }).valid,
    ).toBe(true);

    expect(
      validateVcgComponentParams("vcg.type.kinetic", {
        width: 1120,
        height: 180,
        x: 80,
        y: 48,
        zIndex: 3,
        headline: "Q4 Net Revenue Retention",
        subhead: "Enterprise cohort expansion across 4 regions",
        splitUnit: "word",
        counter: { from: 100, to: 138.4, decimals: 1, suffix: "%" },
      }).valid,
    ).toBe(true);

    expect(
      validateVcgComponentParams("vcg.chart.animated", {
        width: 720,
        height: 420,
        x: 80,
        y: 230,
        zIndex: 1,
        chartType: "bar",
        series: [{ name: "ARR ($M)", values: [24, 39, 58, 91], color: "#38bdf8" }],
        axis: { xLabel: "Quarter", yLabel: "ARR ($M)", min: 0, max: 100 },
        categories: ["Q1", "Q2", "Q3", "Q4"],
        callout: { seriesIndex: 0, pointIndex: 3, label: "+57% YoY Peak" },
      }).valid,
    ).toBe(true);

    expect(
      validateVcgComponentParams("vcg.ui.showcase", {
        width: 400,
        height: 420,
        x: 820,
        y: 230,
        zIndex: 2,
        title: "Live Cohort Telemetry",
        chrome: "macos",
        focusBox: { x: 0.12, y: 0.25, width: 0.76, height: 0.45 },
        cursorFrom: { x: 0.85, y: 0.85 },
        cursorTo: { x: 0.5, y: 0.48 },
        clickAtFrame: 24,
      }).valid,
    ).toBe(true);
  });

  it("fails closed on NaN, truncated bar chart baselines, out-of-bounds focusBox, URLs, and scripts", () => {
    // Truncated positive baseline on bar chart must fail closed (VCG-03 rule).
    const badBaseline = validateVcgComponentParams("vcg.chart.animated", {
      width: 640,
      height: 360,
      chartType: "bar",
      series: [{ name: "S", values: [80, 90] }],
      axis: { xLabel: "X", yLabel: "Y", min: 50, max: 100 },
    });
    expect(badBaseline.valid).toBe(false);
    expect(badBaseline.issues[0]?.code).toBe("CONTENT_PARAM_OUT_OF_RANGE");

    // NaN value in series.
    const nanSeries = validateVcgComponentParams("vcg.chart.animated", {
      width: 640,
      height: 360,
      chartType: "line",
      series: [{ name: "S", values: [10, Number.NaN] }],
      axis: { xLabel: "X", yLabel: "Y" },
    });
    expect(nanSeries.valid).toBe(false);

    // Out-of-bounds focusBox (x + width > 1).
    const badFocus = validateVcgComponentParams("vcg.ui.showcase", {
      width: 400,
      height: 300,
      title: "Card",
      focusBox: { x: 0.6, y: 0.2, width: 0.6, height: 0.4 },
    });
    expect(badFocus.valid).toBe(false);

    // External URL in assetHash or background must fail closed (I-7).
    const badAsset = validateVcgComponentParams("vcg.ui.showcase", {
      width: 400,
      height: 300,
      title: "Card",
      assetHash: "https://evil.example.com/screen.png",
    });
    expect(badAsset.valid).toBe(false);
    expect(badAsset.issues[0]?.code).toBe("CONTENT_PARAM_PATH");

    // trimStart > trimEnd must fail closed.
    expect(() =>
      assertVcgComponentParams("vcg.vector.path-morph", {
        width: 200,
        height: 200,
        fromShape: "circle",
        toShape: "star",
        trimStart: 0.8,
        trimEnd: 0.2,
      }),
    ).toThrow(/VCG_PARAM_INVALID/);

    // Negative-truncated bar chart (`max < 0`) or inverted `min >= max` must fail closed.
    expect(
      validateVcgComponentParams("vcg.chart.animated", {
        width: 640,
        height: 360,
        chartType: "bar",
        series: [{ name: "Loss", values: [-80, -60] }],
        axis: { xLabel: "X", yLabel: "Y", min: -100, max: -50 },
      }).valid,
    ).toBe(false);
    expect(
      validateVcgComponentParams("vcg.chart.animated", {
        width: 640,
        height: 360,
        chartType: "line",
        series: [{ name: "S", values: [1, 2] }],
        axis: { xLabel: "X", yLabel: "Y", min: 50, max: 50 },
      }).valid,
    ).toBe(false);

    // Callout referencing pointIndex beyond the target series length must fail closed.
    expect(
      validateVcgComponentParams("vcg.chart.animated", {
        width: 640,
        height: 360,
        chartType: "line",
        series: [
          { name: "Long", values: [1, 2, 3, 4] },
          { name: "Short", values: [1, 2] },
        ],
        axis: { xLabel: "X", yLabel: "Y" },
        callout: { seriesIndex: 1, pointIndex: 3, label: "OOB" },
      }).valid,
    ).toBe(false);

    // Nested structural URL/script strings and undeclared nested keys must fail closed.
    expect(
      validateVcgComponentParams("vcg.chart.animated", {
        width: 640,
        height: 360,
        chartType: "bar",
        series: [{ name: "S", values: [10, 20] }],
        axis: { xLabel: "https://evil.example/x", yLabel: "Y" },
      }).valid,
    ).toBe(false);
    expect(
      validateVcgComponentParams("vcg.ui.showcase", {
        width: 400,
        height: 300,
        title: "Card",
        focusBox: { x: 0.1, y: 0.1, width: 0.5, height: 0.5, eval: "1+1" },
      }).valid,
    ).toBe(false);

    // Phase 2B GPU/shader domain checks: physical IOR >= 1.01, integer nodeCount/blobCount, bounded toneMapping.
    expect(
      validateVcgComponentParams("vcg.material.glass", {
        width: 640,
        height: 360,
        ior: 1.52,
        dispersion: 0.04,
        roughness: 0.1,
        frost: 0.15,
        cardTitle: "Refractive Slab",
      }).valid,
    ).toBe(true);
    expect(
      validateVcgComponentParams("vcg.material.glass", {
        width: 640,
        height: 360,
        ior: 0.8,
      }).valid,
    ).toBe(false);
    expect(
      validateVcgComponentParams("vcg.sdf.field2d", {
        width: 640,
        height: 360,
        nodeCount: 3.5,
      }).valid,
    ).toBe(false);
    expect(
      validateVcgComponentParams("vcg.material.liquid-sdf", {
        width: 640,
        height: 360,
        absorptionSigma: 1.8,
        blobCount: 4.2,
      }).valid,
    ).toBe(false);
    expect(
      validateVcgComponentParams("vcg.post.cinematic-chain", {
        width: 640,
        height: 360,
        toneMapping: "reinhard-unknown",
      }).valid,
    ).toBe(false);

    // Reject script/HTML/GLSL payloads in display text (`cardTitle`, `headline`) and color tokens (`tintColor`).
    const scriptCard = validateVcgComponentParams("vcg.material.glass", {
      width: 640,
      height: 360,
      cardTitle: "<script>alert(1)</script>",
    });
    expect(scriptCard.valid).toBe(false);
    expect(scriptCard.issues[0]?.code).toBe("CONTENT_PARAM_SCRIPT");

    const imgTagCard = validateVcgComponentParams("vcg.material.glass", {
      width: 640,
      height: 360,
      cardTitle: "<img src=x onerror=alert(1)>",
    });
    expect(imgTagCard.valid).toBe(false);
    expect(imgTagCard.issues[0]?.code).toBe("CONTENT_PARAM_SCRIPT");

    const glslColor = validateVcgComponentParams("vcg.material.glass", {
      width: 640,
      height: 360,
      tintColor: "#version 300 es\nvoid main(){ gl_FragColor = vec4(1.0); }",
    });
    expect(glslColor.valid).toBe(false);
    expect(glslColor.issues[0]?.code).toBe("CONTENT_PARAM_SCRIPT");

    const nonHexColor = validateVcgComponentParams("vcg.material.glass", {
      width: 640,
      height: 360,
      tintColor: "rgb(255, 0, 0)",
    });
    expect(nonHexColor.valid).toBe(false);
    expect(nonHexColor.issues[0]?.code).toBe("CONTENT_PARAM_TYPE");

    // Milestone 3A P1 operators: paper, analytic2d particles, natural water, PBR surface.
    expect(
      validateVcgComponentParams("vcg.paper.illustrated", {
        width: 1280,
        height: 720,
        paperStyle: "risograph",
        grainScale: 1.2,
        inkBleed: 0.42,
        boilFps: 0,
        paperColor: "#faf5eb",
        inkColor: "#1f2937",
        accentInkColor: "#e11d48",
      }).valid,
    ).toBe(true);
    expect(
      validateVcgComponentParams("vcg.particle.analytic2d", {
        width: 1280,
        height: 720,
        preset: "dust",
        count: 32,
        background: "transparent",
      }).valid,
    ).toBe(true);
    expect(
      validateVcgComponentParams("vcg.particle.analytic2d", {
        width: 1280,
        height: 720,
        preset: "dust",
        count: 14.5,
      }).valid,
    ).toBe(false);
    expect(
      validateVcgComponentParams("vcg.water.surface", {
        width: 1280,
        height: 720,
        profile: "still-pond",
        waveAmplitude: 0.24,
        mistDensity: 0.35,
        shorePosition: 0.26,
      }).valid,
    ).toBe(true);
    expect(
      validateVcgComponentParams("vcg.material.pbr-surface", {
        width: 1280,
        height: 720,
        finish: "brushed-metal",
        metallic: 0.9,
        roughness: 0.22,
        anisotropy: 0.65,
      }).valid,
    ).toBe(true);
  });
});
