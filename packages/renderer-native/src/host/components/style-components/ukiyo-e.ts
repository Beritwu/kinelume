// M5-01 (RA-21) — `vcg.art.ukiyo-e`: woodblock-print art algorithm.
//
// Warm washi paper with deterministic fibers and grain, a woodblock registration
// border, a rising sun with concentric halo, a distant Fuji silhouette and
// layered Hokusai-inspired curling Bezier waves whose crests foam and travel with
// `frame`. A vermilion hanko seal and a framed title cartouche complete the print.

import type { FrameComponentRng, VcgUkiyoEProps } from "@motion/core/frame-component";
import { createElement, type ReactNode } from "react";

import {
  CJK_STACK,
  SERIF_STACK,
  animationFrameFor,
  clamp,
  clamp01,
  clampInt,
  fmt,
  nextRange,
  nextUnit,
  svgNamespace,
} from "./util.js";

const DEFAULT_PALETTE: VcgUkiyoEProps["palette"] = Object.freeze({
  paper: "#f4e4c1",
  indigo: "#1b3a5c",
  prussian: "#0f2a44",
  foam: "#f8f4e6",
  sun: "#e8c07d",
  vermilion: "#c1352a",
  ink: "#14212e",
});

interface WaveShape {
  readonly band: string;
  readonly edge: string;
  readonly baseY: number;
  readonly amplitude: number;
  readonly cycles: number;
  readonly phase: number;
}

function waveHeightAt(
  x: number,
  width: number,
  baseY: number,
  amplitude: number,
  cycles: number,
  phase: number,
): number {
  const u = x / Math.max(1, width);
  return (
    baseY -
    amplitude * (0.5 + 0.5 * Math.sin(u * Math.PI * 2 * cycles + phase)) -
    amplitude * 0.26 * Math.sin(u * Math.PI * 2 * cycles * 2.35 + phase * 1.4)
  );
}

function buildWave(
  width: number,
  height: number,
  baseY: number,
  amplitude: number,
  cycles: number,
  phase: number,
): WaveShape {
  const startX = -width * 0.15;
  const endX = width * 1.15;
  const steps = 48;
  const points: [number, number][] = [];
  for (let index = 0; index <= steps; index += 1) {
    const x = startX + ((endX - startX) * index) / steps;
    points.push([x, waveHeightAt(x, width, baseY, amplitude, cycles, phase)]);
  }
  const first = points[0] as [number, number];
  const last = points[points.length - 1] as [number, number];
  // Catmull-Rom -> cubic Bezier conversion: genuine smooth curling Bezier
  // crests instead of a densely sampled polyline.
  let edge = `M ${fmt(first[0])} ${fmt(first[1])}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const p0 = points[Math.max(0, index - 1)] as [number, number];
    const p1 = points[index] as [number, number];
    const p2 = points[index + 1] as [number, number];
    const p3 = points[Math.min(points.length - 1, index + 2)] as [number, number];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    edge += ` C ${fmt(c1x)} ${fmt(c1y)} ${fmt(c2x)} ${fmt(c2y)} ${fmt(p2[0])} ${fmt(p2[1])}`;
  }
  const band = `M ${fmt(startX)} ${fmt(height)} L ${fmt(first[0])} ${fmt(first[1])}${edge.slice(edge.indexOf(" C "))} L ${fmt(last[0])} ${fmt(height)} Z`;
  return { band, edge, baseY, amplitude, cycles, phase };
}

function fujiPath(cx: number, peakY: number, baseY: number, halfBase: number): string {
  return (
    `M ${fmt(cx - halfBase)} ${fmt(baseY)} ` +
    `Q ${fmt(cx - halfBase * 0.58)} ${fmt(peakY + (baseY - peakY) * 0.06)} ${fmt(cx)} ${fmt(peakY)} ` +
    `Q ${fmt(cx + halfBase * 0.58)} ${fmt(peakY + (baseY - peakY) * 0.06)} ${fmt(cx + halfBase)} ${fmt(baseY)} Z`
  );
}

export function renderVcgUkiyoE(
  props: VcgUkiyoEProps,
  frame: number,
  fps: number,
  rng: FrameComponentRng,
): ReactNode {
  const width = Math.max(1, props.width);
  const height = Math.max(1, props.height);
  const palette = props.palette ?? DEFAULT_PALETTE;
  const waveLayers = clampInt(props.waveLayers ?? 4, 2, 7);
  const sunElevation = clamp(props.sunElevation ?? 30, 5, 85);
  const tempo = clamp(props.tempo ?? 1, 0.25, 3);
  const paperGrain = clamp01(props.paperGrain ?? 0.4);
  const safeFps = Math.max(1, fps);
  const t = (animationFrameFor(frame) / safeFps) * tempo;
  const minSide = Math.min(width, height);
  const ns = svgNamespace(
    "ukiyo-e",
    {
      title: props.title,
      subtitle: props.subtitle,
      hankoText: props.hankoText,
      palette,
      waveLayers,
      sunElevation,
      tempo,
      paperGrain,
    },
    width,
    height,
  );

  /* ----------------------------------------------------------- paper fibers */
  // One combined path (not 46 hairline primitives): Chrome's tile rasteriser
  // can produce sub-pixel AA jitter on many separate faint thin lines, which
  // breaks byte-identical random-seek determinism. A single deterministic path
  // keeps the washi texture while painting as one display-list op.
  const fiberSegments: string[] = [];
  for (let index = 0; index < 46; index += 1) {
    const x = nextUnit(rng) * width;
    const y = nextUnit(rng) * height;
    const length = nextRange(rng, 12, 64);
    const angle = nextRange(rng, 0, Math.PI * 2);
    nextRange(rng, 0.6, 1.6);
    fiberSegments.push(
      `M ${fmt(x)} ${fmt(y)} L ${fmt(x + Math.cos(angle) * length)} ${fmt(y + Math.sin(angle) * length)}`,
    );
  }
  const fiberPath = fiberSegments.join(" ");
  const fiberNodes: ReactNode = createElement("path", {
    key: "paper-fibers",
    d: fiberPath,
    fill: "none",
    stroke: palette.ink,
    strokeOpacity: 0.035 + paperGrain * 0.055,
    strokeWidth: fmt(Math.max(1, minSide * 0.0034)),
    strokeLinecap: "round",
    shapeRendering: "crispEdges",
  });
  const grainNodes: ReactNode[] = [];
  for (let index = 0; index < 90; index += 1) {
    grainNodes.push(
      createElement("circle", {
        key: `speck-${index}`,
        cx: fmt(nextUnit(rng) * width),
        cy: fmt(nextUnit(rng) * height),
        r: fmt(nextRange(rng, 0.3, 1.1)),
        fill: index % 3 === 0 ? palette.indigo : palette.ink,
        fillOpacity: paperGrain * nextRange(rng, 0.04, 0.14),
      }),
    );
  }

  /* ---------------------------------------------------------------- sun disc */
  const sunCx = width * 0.74;
  const sunCy = height * (0.15 + ((85 - sunElevation) / 85) * 0.3);
  const sunR = minSide * 0.16;
  const sunNodes = createElement(
    "g",
    { key: "sun" },
    createElement("circle", {
      cx: fmt(sunCx),
      cy: fmt(sunCy),
      r: fmt(sunR * 1.32),
      fill: palette.sun,
      fillOpacity: 0.14,
    }),
    createElement("circle", {
      cx: fmt(sunCx),
      cy: fmt(sunCy),
      r: fmt(sunR * (1 + 0.02 * Math.sin(t * 0.9))),
      fill: palette.sun,
    }),
    createElement("circle", {
      cx: fmt(sunCx),
      cy: fmt(sunCy),
      r: fmt(sunR * 1.24),
      fill: "none",
      stroke: palette.vermilion,
      strokeOpacity: 0.28,
      strokeWidth: Math.max(0.8, minSide * 0.0035),
    }),
    createElement("circle", {
      cx: fmt(sunCx),
      cy: fmt(sunCy),
      r: fmt(sunR * 1.62),
      fill: "none",
      stroke: palette.vermilion,
      strokeOpacity: 0.16,
      strokeWidth: Math.max(0.6, minSide * 0.0022),
      strokeDasharray: `${fmt(minSide * 0.01)} ${fmt(minSide * 0.016)}`,
    }),
  );

  /* ------------------------------------------------------------ Fuji & coast */
  const fujiPeakY = height * 0.29;
  const fujiBaseY = height * 0.62;
  const fujiCx = width * 0.34;
  const fujiHalf = width * 0.19;
  const snowCap =
    `M ${fmt(fujiCx)} ${fmt(fujiPeakY)} ` +
    `L ${fmt(fujiCx + fujiHalf * 0.16)} ${fmt(fujiPeakY + height * 0.075)} ` +
    `L ${fmt(fujiCx + fujiHalf * 0.085)} ${fmt(fujiPeakY + height * 0.066)} ` +
    `L ${fmt(fujiCx + fujiHalf * 0.03)} ${fmt(fujiPeakY + height * 0.086)} ` +
    `L ${fmt(fujiCx)} ${fmt(fujiPeakY + height * 0.06)} ` +
    `L ${fmt(fujiCx - fujiHalf * 0.045)} ${fmt(fujiPeakY + height * 0.084)} ` +
    `L ${fmt(fujiCx - fujiHalf * 0.11)} ${fmt(fujiPeakY + height * 0.062)} ` +
    `L ${fmt(fujiCx - fujiHalf * 0.17)} ${fmt(fujiPeakY + height * 0.078)} Z`;
  const fujiNodes = createElement(
    "g",
    { key: "fuji" },
    createElement("path", {
      d: fujiPath(fujiCx, fujiPeakY, fujiBaseY, fujiHalf),
      fill: palette.indigo,
      fillOpacity: 0.5,
    }),
    createElement("path", {
      d: fujiPath(fujiCx, fujiPeakY, fujiBaseY, fujiHalf),
      fill: "none",
      stroke: palette.prussian,
      strokeOpacity: 0.55,
      strokeWidth: Math.max(1, minSide * 0.004),
    }),
    createElement("path", { d: snowCap, fill: palette.foam, fillOpacity: 0.94 }),
    createElement("path", {
      d: `M ${fmt(fujiCx - fujiHalf * 0.28)} ${fmt(fujiBaseY)} Q ${fmt(fujiCx - fujiHalf * 0.1)} ${fmt(fujiBaseY - height * 0.03)} ${fmt(fujiCx + fujiHalf * 0.2)} ${fmt(fujiBaseY)}`,
      fill: "none",
      stroke: palette.prussian,
      strokeOpacity: 0.3,
      strokeWidth: Math.max(0.8, minSide * 0.003),
    }),
  );

  /* ----------------------------------------------------------------- waves */
  const waveNodes: ReactNode[] = [];
  for (let layer = 0; layer < waveLayers; layer += 1) {
    const baseY = height * (0.5 + layer * 0.082);
    const amplitude = height * (0.045 + layer * 0.012);
    const cycles = 2.1 + layer * 0.55;
    const phase = t * (1.05 + layer * 0.22) + layer * 1.9;
    const shape = buildWave(width, height, baseY, amplitude, cycles, phase);
    const color = layer % 2 === 0 ? palette.prussian : palette.indigo;
    waveNodes.push(
      createElement("path", {
        key: `wave-register-${layer}`,
        d: shape.band,
        fill: palette.vermilion,
        fillOpacity: 0.07,
        transform: `translate(${fmt(minSide * 0.006)} ${fmt(-minSide * 0.004)})`,
      }),
      createElement("path", {
        key: `wave-${layer}`,
        d: shape.band,
        fill: color,
        fillOpacity: 0.78 + layer * 0.03,
      }),
      createElement("path", {
        key: `wave-edge-${layer}`,
        d: shape.edge,
        fill: "none",
        stroke: palette.ink,
        strokeOpacity: 0.52,
        strokeWidth: Math.max(0.9, minSide * (0.003 + layer * 0.0012)),
        strokeLinejoin: "round",
      }),
    );

    // Foam crests + curling claws on the two nearest layers.
    if (layer >= waveLayers - 2) {
      const crestCount = 3 + layer;
      for (let crest = 0; crest < crestCount; crest += 1) {
        const u = (crest + 0.32) / crestCount;
        const crestX = -width * 0.08 + u * width * 1.16;
        const crestY = waveHeightAt(crestX, width, baseY, amplitude, cycles, phase);
        const foamR = minSide * (0.009 + 0.004 * Math.sin(t * 1.7 + crest));
        const claw =
          `M ${fmt(crestX)} ${fmt(crestY)} ` +
          `C ${fmt(crestX + minSide * 0.02)} ${fmt(crestY - minSide * 0.05)} ` +
          `${fmt(crestX + minSide * 0.07)} ${fmt(crestY - minSide * 0.055)} ` +
          `${fmt(crestX + minSide * 0.105)} ${fmt(crestY - minSide * 0.012)}`;
        waveNodes.push(
          createElement(
            "g",
            { key: `foam-${layer}-${crest}` },
            createElement("circle", {
              cx: fmt(crestX - foamR * 1.7),
              cy: fmt(crestY - foamR * 0.2),
              r: fmt(foamR * 0.7),
              fill: palette.foam,
              fillOpacity: 0.86,
            }),
            createElement("circle", {
              cx: fmt(crestX - foamR * 0.3),
              cy: fmt(crestY - foamR * 0.8),
              r: fmt(foamR),
              fill: palette.foam,
              fillOpacity: 0.92,
            }),
            createElement("circle", {
              cx: fmt(crestX + foamR * 1.2),
              cy: fmt(crestY - foamR * 0.45),
              r: fmt(foamR * 0.62),
              fill: palette.foam,
              fillOpacity: 0.82,
            }),
            createElement("path", {
              d: claw,
              fill: "none",
              stroke: palette.foam,
              strokeOpacity: 0.9,
              strokeWidth: Math.max(1, minSide * 0.006),
              strokeLinecap: "round",
            }),
          ),
        );
      }
    }
  }

  /* -------------------------------------------------- registration & border */
  const borderInset = minSide * 0.028;
  const borderNodes = createElement(
    "g",
    { key: "registration" },
    createElement("rect", {
      x: fmt(borderInset),
      y: fmt(borderInset),
      width: fmt(width - borderInset * 2),
      height: fmt(height - borderInset * 2),
      fill: "none",
      stroke: palette.ink,
      strokeWidth: Math.max(1.5, minSide * 0.012),
    }),
    createElement("rect", {
      x: fmt(borderInset * 1.35 + minSide * 0.004),
      y: fmt(borderInset * 1.35 - minSide * 0.003),
      width: fmt(width - borderInset * 2.7),
      height: fmt(height - borderInset * 2.7),
      fill: "none",
      stroke: palette.vermilion,
      strokeOpacity: 0.32,
      strokeWidth: Math.max(0.8, minSide * 0.004),
    }),
    ...([0, 1, 2, 3] as const).map((corner) =>
      createElement("path", {
        key: `corner-mark-${corner}`,
        d:
          corner === 0
            ? `M ${fmt(borderInset * 0.4)} ${fmt(borderInset * 2.2)} V ${fmt(borderInset * 0.4)} H ${fmt(borderInset * 2.2)}`
            : corner === 1
              ? `M ${fmt(width - borderInset * 2.2)} ${fmt(borderInset * 0.4)} H ${fmt(width - borderInset * 0.4)} V ${fmt(borderInset * 2.2)}`
              : corner === 2
                ? `M ${fmt(borderInset * 0.4)} ${fmt(height - borderInset * 2.2)} V ${fmt(height - borderInset * 0.4)} H ${fmt(borderInset * 2.2)}`
                : `M ${fmt(width - borderInset * 2.2)} ${fmt(height - borderInset * 0.4)} H ${fmt(width - borderInset * 0.4)} V ${fmt(height - borderInset * 2.2)}`,
        fill: "none",
        stroke: palette.ink,
        strokeOpacity: 0.65,
        strokeWidth: Math.max(0.8, minSide * 0.0035),
      }),
    ),
  );

  /* -------------------------------------------------------------- hanko seal */
  const sealSize = minSide * 0.14;
  const sealX = width * 0.8;
  const sealY = height * 0.1;
  const hanko = createElement(
    "g",
    {
      key: "hanko",
      transform: `rotate(-3 ${fmt(sealX + sealSize / 2)} ${fmt(sealY + sealSize / 2)})`,
    },
    createElement("rect", {
      x: fmt(sealX),
      y: fmt(sealY),
      width: fmt(sealSize),
      height: fmt(sealSize),
      rx: fmt(sealSize * 0.08),
      fill: palette.vermilion,
      stroke: palette.ink,
      strokeWidth: Math.max(1.2, minSide * 0.005),
    }),
    createElement("rect", {
      x: fmt(sealX + sealSize * 0.1),
      y: fmt(sealY + sealSize * 0.1),
      width: fmt(sealSize * 0.8),
      height: fmt(sealSize * 0.8),
      rx: fmt(sealSize * 0.04),
      fill: "none",
      stroke: palette.paper,
      strokeOpacity: 0.6,
      strokeWidth: Math.max(0.8, minSide * 0.003),
    }),
    createElement(
      "text",
      {
        x: fmt(sealX + sealSize * 0.5),
        y: fmt(sealY + sealSize * 0.56),
        textAnchor: "middle",
        dominantBaseline: "middle",
        fill: palette.paper,
        fontSize: fmt(sealSize * 0.52),
        fontWeight: 700,
        fontFamily: CJK_STACK,
      },
      props.hankoText,
    ),
  );

  /* --------------------------------------------------------- title cartouche */
  const cartX = width * 0.06;
  const cartY = height * 0.79;
  const cartW = Math.min(width * 0.52, width - cartX * 2);
  const cartH = height * 0.13;
  const cartouche = createElement(
    "g",
    { key: "cartouche" },
    createElement("rect", {
      x: fmt(cartX),
      y: fmt(cartY),
      width: fmt(cartW),
      height: fmt(cartH),
      fill: palette.paper,
      fillOpacity: 0.94,
      stroke: palette.ink,
      strokeWidth: Math.max(1.5, minSide * 0.006),
    }),
    createElement("rect", {
      x: fmt(cartX + minSide * 0.008),
      y: fmt(cartY + minSide * 0.008),
      width: fmt(cartW - minSide * 0.016),
      height: fmt(cartH - minSide * 0.016),
      fill: "none",
      stroke: palette.vermilion,
      strokeOpacity: 0.4,
      strokeWidth: Math.max(0.6, minSide * 0.0022),
    }),
    createElement("rect", {
      x: fmt(cartX),
      y: fmt(cartY),
      width: fmt(Math.max(3, cartW * 0.018)),
      height: fmt(cartH),
      fill: palette.vermilion,
    }),
    createElement(
      "text",
      {
        x: fmt(cartX + cartW * 0.06),
        y: fmt(cartY + cartH * 0.5),
        fill: palette.ink,
        fontSize: fmt(clamp(width * 0.034, 12, 42)),
        fontWeight: 700,
        fontFamily: SERIF_STACK,
        letterSpacing: "0.06em",
      },
      props.title.toUpperCase(),
    ),
    props.subtitle === undefined
      ? null
      : createElement(
          "text",
          {
            x: fmt(cartX + cartW * 0.062),
            y: fmt(cartY + cartH * 0.79),
            fill: palette.prussian,
            fontSize: fmt(clamp(width * 0.017, 8, 22)),
            fontWeight: 600,
            fontFamily: SERIF_STACK,
            letterSpacing: "0.22em",
          },
          props.subtitle.toUpperCase(),
        ),
  );

  return createElement(
    "svg",
    {
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      "data-vcg-operator": "vcg.art.ukiyo-e",
      "data-art-waves": String(waveLayers),
      style: { display: "block" },
    },
    createElement(
      "defs",
      { key: "defs" },
      createElement(
        "linearGradient",
        { id: `${ns}-paper`, x1: 0, y1: 0, x2: 0.4, y2: 1 },
        createElement("stop", { offset: 0, stopColor: palette.paper }),
        createElement("stop", { offset: 0.62, stopColor: palette.foam }),
        createElement("stop", { offset: 1, stopColor: palette.paper }),
      ),
    ),
    createElement("rect", { key: "paper", x: 0, y: 0, width, height, fill: `url(#${ns}-paper)` }),
    createElement("g", { key: "fibers" }, fiberNodes),
    createElement("g", { key: "grain" }, ...grainNodes),
    sunNodes,
    fujiNodes,
    ...waveNodes,
    borderNodes,
    hanko,
    cartouche,
  );
}
