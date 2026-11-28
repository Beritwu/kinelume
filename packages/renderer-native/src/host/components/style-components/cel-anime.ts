// M5-01 (RA-21) — `vcg.art.cel-anime`: 80s cel-shaded anime art algorithm.
//
// Genuine procedural composition: a multi-stop cel sky, hard two-tone clouds
// clipped against crisp ink outlines, a radial speed burst around an ink-framed
// hero emblem, a diagonal specular sheen sweep, film halation and — per pure-data
// `motif` — falling sakura, kinetic speed lines or rising steam. Every value is a
// pure function of `(props, frame, fps, rng)`.

import type { FrameComponentRng, VcgCelAnimeProps } from "@motion/core/frame-component";
import { createElement, type ReactNode } from "react";

import {
  DISPLAY_STACK,
  SANS_STACK,
  animationFrameFor,
  clamp,
  clamp01,
  clampInt,
  fmt,
  nextRange,
  nextUnit,
  svgNamespace,
  wrap,
} from "./util.js";

const DEFAULT_PALETTE: VcgCelAnimeProps["palette"] = Object.freeze({
  skyTop: "#2b1055",
  skyBottom: "#ff6b9d",
  ink: "#12041f",
  accent: "#ff2e88",
  highlight: "#ffe66d",
  shadow: "#4a044e",
});

interface CloudCircle {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
}

interface CloudSpec {
  readonly circles: readonly CloudCircle[];
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function buildCloud(rng: FrameComponentRng, width: number, height: number): CloudSpec {
  const cx = width * nextRange(rng, 0.1, 0.86);
  const cy = height * nextRange(rng, 0.14, 0.34);
  const baseR = Math.min(width, height) * nextRange(rng, 0.055, 0.09);
  const bumps = 5;
  const circles: CloudCircle[] = [];
  for (let index = 0; index < bumps; index += 1) {
    const offset = (index / (bumps - 1)) * 2 - 1;
    const x = cx + offset * baseR * 1.65 + nextRange(rng, -0.12, 0.12) * baseR;
    const y = cy - Math.sqrt(Math.max(0, 1 - offset * offset)) * baseR * 0.62;
    const radius = baseR * (0.66 + 0.4 * (1 - Math.abs(offset))) * nextRange(rng, 0.92, 1.08);
    circles.push({ cx: x, cy: y, r: radius });
  }
  const left = Math.min(...circles.map((circle) => circle.cx - circle.r));
  const right = Math.max(...circles.map((circle) => circle.cx + circle.r));
  const top = Math.min(...circles.map((circle) => circle.cy - circle.r));
  const bottom = Math.max(...circles.map((circle) => circle.cy + circle.r));
  return { circles, left, right, top, bottom };
}

function petalPath(size: number): string {
  return (
    `M 0 0 C ${fmt(-size * 0.92)} ${fmt(-size * 0.32)} ${fmt(-size * 0.62)} ${fmt(-size * 1.16)} 0 ${fmt(-size * 1.38)} ` +
    `C ${fmt(size * 0.62)} ${fmt(-size * 1.16)} ${fmt(size * 0.92)} ${fmt(-size * 0.32)} 0 0 Z`
  );
}

function shieldPath(cx: number, cy: number, radius: number): string {
  return (
    `M ${fmt(cx)} ${fmt(cy - radius)} ` +
    `L ${fmt(cx + radius * 0.92)} ${fmt(cy - radius * 0.34)} ` +
    `L ${fmt(cx + radius * 0.72)} ${fmt(cy + radius * 0.56)} ` +
    `L ${fmt(cx)} ${fmt(cy + radius * 1.04)} ` +
    `L ${fmt(cx - radius * 0.72)} ${fmt(cy + radius * 0.56)} ` +
    `L ${fmt(cx - radius * 0.92)} ${fmt(cy - radius * 0.34)} Z`
  );
}

export function renderVcgCelAnime(
  props: VcgCelAnimeProps,
  frame: number,
  fps: number,
  rng: FrameComponentRng,
): ReactNode {
  const width = Math.max(1, props.width);
  const height = Math.max(1, props.height);
  const palette = props.palette ?? DEFAULT_PALETTE;
  const motif = props.motif ?? "sakura";
  const particleCount = clampInt(props.particleCount ?? 40, 4, 96);
  const tempo = clamp(props.tempo ?? 1, 0.25, 3);
  const halation = clamp01(props.halationIntensity ?? 0.35);
  const safeFps = Math.max(1, fps);
  const t = (animationFrameFor(frame) / safeFps) * tempo;
  const minSide = Math.min(width, height);
  const ns = svgNamespace(
    "cel-anime",
    {
      title: props.title,
      subtitle: props.subtitle,
      palette,
      motif,
      particleCount,
      tempo,
      halation,
    },
    width,
    height,
  );

  const clouds: CloudSpec[] = [];
  for (let index = 0; index < 3; index += 1) {
    clouds.push(buildCloud(rng, width, height));
  }

  const sunX = width * 0.76;
  const sunY = height * 0.2;
  const sunR = minSide * 0.13;

  const heroX = width * 0.5;
  const heroY = height * 0.47;
  const heroR = minSide * 0.17;

  /* ------------------------------------------------------------ background */
  const background = createElement(
    "g",
    { key: "bg" },
    createElement("rect", { x: 0, y: 0, width, height, fill: `url(#${ns}-sky)` }),
    createElement("circle", {
      cx: sunX,
      cy: sunY,
      r: sunR * 1.55,
      fill: palette.accent,
      fillOpacity: 0.16 + 0.18 * halation,
      filter: `url(#${ns}-halation)`,
    }),
    createElement("circle", { cx: sunX, cy: sunY, r: sunR, fill: palette.highlight }),
    createElement("circle", {
      cx: sunX,
      cy: sunY,
      r: sunR * 0.62,
      fill: palette.accent,
      fillOpacity: 0.55,
    }),
    createElement("circle", {
      cx: sunX,
      cy: sunY,
      r: sunR * 1.3,
      fill: "none",
      stroke: palette.highlight,
      strokeOpacity: 0.35,
      strokeWidth: Math.max(1, minSide * 0.004),
    }),
  );

  /* ---------------------------------------------------------------- clouds */
  const cloudNodes: ReactNode[] = [];
  clouds.forEach((cloud, index) => {
    const clipId = `${ns}-cloud-${index}`;
    cloudNodes.push(
      createElement(
        "g",
        { key: `cloud-${index}` },
        createElement(
          "g",
          null,
          ...cloud.circles.map((circle, circleIndex) =>
            createElement("circle", {
              key: `puff-${circleIndex}`,
              cx: fmt(circle.cx),
              cy: fmt(circle.cy),
              r: fmt(circle.r),
              fill: palette.highlight,
            }),
          ),
        ),
        createElement(
          "g",
          { clipPath: `url(#${clipId})` },
          createElement("rect", {
            x: fmt(cloud.left - 4),
            y: fmt(cloud.top),
            width: fmt(cloud.right - cloud.left + 8),
            height: fmt(cloud.bottom - cloud.top + 8),
            fill: palette.shadow,
            fillOpacity: 0.92,
            transform: `translate(0 ${fmt(Math.max(2, minSide * 0.012))})`,
          }),
          createElement("rect", {
            x: fmt(cloud.left - 4),
            y: fmt(cloud.top),
            width: fmt(cloud.right - cloud.left + 8),
            height: fmt((cloud.bottom - cloud.top + 8) * 0.42),
            fill: palette.highlight,
            fillOpacity: 0.34,
          }),
        ),
        createElement(
          "g",
          { fill: "none", stroke: palette.ink, strokeWidth: fmt(Math.max(1.4, minSide * 0.009)) },
          ...cloud.circles.map((circle, circleIndex) =>
            createElement("circle", {
              key: `stroke-${circleIndex}`,
              cx: fmt(circle.cx),
              cy: fmt(circle.cy),
              r: fmt(circle.r),
            }),
          ),
        ),
      ),
    );
  });

  /* ----------------------------------------------------------- hero & burst */
  const burstNodes: ReactNode[] = [];
  const burstCount = 26;
  for (let index = 0; index < burstCount; index += 1) {
    const angle = (index / burstCount) * Math.PI * 2 + t * 0.26;
    const inner = heroR * 1.16;
    const outer = heroR * (1.72 + 0.38 * Math.sin(t * 2.4 + index * 1.71));
    burstNodes.push(
      createElement("line", {
        key: `burst-${index}`,
        x1: fmt(heroX + Math.cos(angle) * inner),
        y1: fmt(heroY + Math.sin(angle) * inner),
        x2: fmt(heroX + Math.cos(angle) * outer),
        y2: fmt(heroY + Math.sin(angle) * outer),
        stroke: index % 2 === 0 ? palette.highlight : palette.accent,
        strokeOpacity: 0.36,
        strokeWidth: fmt(Math.max(1, minSide * (0.003 + (index % 3) * 0.0016))),
        strokeLinecap: "round",
      }),
    );
  }

  const shield = shieldPath(heroX, heroY, heroR);
  const hero = createElement(
    "g",
    { key: "hero" },
    ...burstNodes,
    createElement("circle", {
      cx: heroX,
      cy: heroY,
      r: heroR * 1.28,
      fill: "none",
      stroke: palette.ink,
      strokeOpacity: 0.35,
      strokeWidth: Math.max(1, minSide * 0.004),
      strokeDasharray: `${fmt(minSide * 0.02)} ${fmt(minSide * 0.014)}`,
    }),
    createElement("path", {
      d: shield,
      fill: palette.accent,
      stroke: palette.ink,
      strokeWidth: fmt(Math.max(3, minSide * 0.018)),
      strokeLinejoin: "round",
    }),
    createElement(
      "g",
      { clipPath: `url(#${ns}-hero-clip)` },
      createElement("path", {
        d: `M ${fmt(heroX)} ${fmt(heroY - heroR * 1.2)} H ${fmt(heroX + heroR * 1.3)} V ${fmt(heroY + heroR * 1.4)} H ${fmt(heroX - heroR * 0.1)} Z`,
        fill: palette.shadow,
        fillOpacity: 0.62,
      }),
    ),
    createElement("path", {
      d: shield,
      fill: "none",
      stroke: palette.highlight,
      strokeOpacity: 0.9,
      strokeWidth: fmt(Math.max(1.5, minSide * 0.006)),
      strokeLinejoin: "round",
    }),
    createElement("ellipse", {
      cx: heroX,
      cy: heroY - heroR * 0.06,
      rx: heroR * 0.46,
      ry: heroR * 0.17,
      fill: palette.ink,
    }),
    createElement("rect", {
      x: fmt(heroX - heroR * 0.3),
      y: fmt(heroY - heroR * 0.14),
      width: fmt(heroR * 0.42),
      height: fmt(heroR * 0.07),
      fill: palette.highlight,
      fillOpacity: 0.9,
      transform: `rotate(-12 ${fmt(heroX)} ${fmt(heroY)})`,
    }),
    createElement("path", {
      d: `M ${fmt(heroX)} ${fmt(heroY - heroR * 0.52)} L ${fmt(heroX + heroR * 0.14)} ${fmt(heroY - heroR * 0.22)} L ${fmt(heroX)} ${fmt(heroY + heroR * 0.16)} L ${fmt(heroX - heroR * 0.14)} ${fmt(heroY - heroR * 0.22)} Z`,
      fill: palette.highlight,
      fillOpacity: 0.85,
      stroke: palette.ink,
      strokeWidth: fmt(Math.max(1.2, minSide * 0.005)),
    }),
  );

  /* ------------------------------------------------------------- particles */
  const particleNodes: ReactNode[] = [];
  if (motif === "sakura") {
    for (let index = 0; index < particleCount; index += 1) {
      const u = nextUnit(rng);
      const v = nextUnit(rng);
      const spin = nextRange(rng, 0, 360);
      const phase = nextRange(rng, 0, Math.PI * 2);
      const depth = nextRange(rng, 0.6, 1.35);
      const x = wrap(u * width + Math.sin(t * 0.9 + phase) * width * 0.045, width);
      const y = wrap(v * height + t * height * 0.16, height + 80) - 40;
      const size = minSide * 0.0085 * depth;
      particleNodes.push(
        createElement("path", {
          key: `sakura-${index}`,
          d: petalPath(size),
          fill: index % 3 === 0 ? palette.highlight : palette.accent,
          fillOpacity: 0.55 + 0.35 * clamp01(depth - 0.6),
          stroke: palette.ink,
          strokeOpacity: 0.5,
          strokeWidth: Math.max(0.5, size * 0.12),
          transform: `translate(${fmt(x)} ${fmt(y)}) rotate(${fmt(spin + t * 96 * depth, 1)})`,
        }),
      );
    }
  } else if (motif === "speedlines") {
    for (let index = 0; index < particleCount; index += 1) {
      const y = nextRange(rng, 0.04, 0.96) * height;
      const length = width * nextRange(rng, 0.06, 0.22);
      const speed = nextRange(rng, 0.35, 0.8);
      const x = wrap(nextRange(rng, 0, width) + t * width * speed, width + length) - length;
      particleNodes.push(
        createElement("line", {
          key: `speed-${index}`,
          x1: fmt(x),
          y1: fmt(y),
          x2: fmt(x + length),
          y2: fmt(y),
          stroke: index % 3 === 0 ? palette.accent : palette.highlight,
          strokeOpacity: 0.42,
          strokeWidth: fmt(nextRange(rng, 1, 3)),
          strokeLinecap: "round",
        }),
      );
    }
  } else {
    for (let index = 0; index < particleCount; index += 1) {
      const u = nextUnit(rng);
      const v = nextUnit(rng);
      const phase = nextRange(rng, 0, Math.PI * 2);
      const rise = wrap(v * height + t * height * 0.3, height * 1.1);
      const y = height * 1.05 - rise;
      const x = wrap(u * width + Math.sin(t * 1.3 + phase) * width * 0.035, width);
      const fade = clamp01(y / height);
      const radius = minSide * (0.012 + (1 - fade) * 0.02);
      particleNodes.push(
        createElement(
          "g",
          { key: `steam-${index}`, opacity: 0.44 * fade },
          createElement("circle", {
            cx: fmt(x),
            cy: fmt(y),
            r: fmt(radius),
            fill: palette.highlight,
            fillOpacity: 0.5,
          }),
          createElement("circle", {
            cx: fmt(x + radius * 0.35),
            cy: fmt(y - radius * 0.3),
            r: fmt(radius * 0.62),
            fill: palette.accent,
            fillOpacity: 0.34,
          }),
        ),
      );
    }
  }

  /* ------------------------------------------------------ sheen & film grain */
  const sheenShift = wrap(t * 0.24, 1) * (width * 1.7) - width * 0.35;
  const sheen = createElement(
    "g",
    {
      key: "sheen",
      transform: `rotate(-22 ${fmt(width * 0.5)} ${fmt(height * 0.5)}) translate(${fmt(sheenShift)} 0)`,
      pointerEvents: "none",
    },
    createElement("polygon", {
      points: `${fmt(width * 0.06)},${fmt(-height)} ${fmt(width * 0.17)},${fmt(-height)} ${fmt(width * 0.25)},${fmt(height * 2)} ${fmt(width * 0.14)},${fmt(height * 2)}`,
      fill: palette.highlight,
      fillOpacity: 0.16,
    }),
    createElement("polygon", {
      points: `${fmt(width * 0.19)},${fmt(-height)} ${fmt(width * 0.215)},${fmt(-height)} ${fmt(width * 0.295)},${fmt(height * 2)} ${fmt(width * 0.27)},${fmt(height * 2)}`,
      fill: palette.accent,
      fillOpacity: 0.14,
    }),
  );

  const grainNodes: ReactNode[] = [];
  for (let index = 0; index < 56; index += 1) {
    grainNodes.push(
      createElement("circle", {
        key: `grain-${index}`,
        cx: fmt(nextUnit(rng) * width),
        cy: fmt(nextUnit(rng) * height),
        r: fmt(nextRange(rng, 0.4, 1.3)),
        fill: index % 2 === 0 ? palette.highlight : palette.ink,
        fillOpacity: nextRange(rng, 0.04, 0.12),
      }),
    );
  }

  /* -------------------------------------------------------------- title card */
  const cardX = width * 0.055;
  const cardY = height * 0.755;
  const cardW = Math.min(width * 0.62, width - cardX * 2);
  const cardH = height * 0.17;
  const titleFont = clamp(width * 0.058, 18, 72);
  const subtitleFont = clamp(width * 0.021, 9, 26);

  const titleCard = createElement(
    "g",
    { key: "title-card" },
    createElement(
      "g",
      { transform: `translate(${fmt(cardX)} ${fmt(cardY)}) skewX(-8)` },
      createElement("rect", {
        x: 0,
        y: 0,
        width: fmt(cardW),
        height: fmt(cardH),
        fill: palette.ink,
        fillOpacity: 0.9,
        stroke: palette.highlight,
        strokeWidth: Math.max(1, minSide * 0.005),
      }),
      createElement("rect", {
        x: 0,
        y: 0,
        width: fmt(Math.max(4, cardW * 0.022)),
        height: fmt(cardH),
        fill: palette.accent,
      }),
    ),
    createElement(
      "text",
      {
        x: fmt(cardX + cardW * 0.07 + 2.5),
        y: fmt(cardY + cardH * 0.58 + 2.5),
        fill: palette.shadow,
        fontSize: fmt(titleFont),
        fontWeight: 900,
        fontFamily: DISPLAY_STACK,
        letterSpacing: "0.035em",
      },
      props.title,
    ),
    createElement(
      "text",
      {
        x: fmt(cardX + cardW * 0.07),
        y: fmt(cardY + cardH * 0.58),
        fill: palette.highlight,
        fontSize: fmt(titleFont),
        fontWeight: 900,
        fontFamily: DISPLAY_STACK,
        letterSpacing: "0.035em",
        stroke: palette.ink,
        strokeWidth: Math.max(0.6, minSide * 0.0025),
        paintOrder: "stroke",
      },
      props.title,
    ),
    props.subtitle === undefined
      ? null
      : createElement(
          "text",
          {
            x: fmt(cardX + cardW * 0.075),
            y: fmt(cardY + cardH * 0.87),
            fill: palette.accent,
            fontSize: fmt(subtitleFont),
            fontWeight: 700,
            fontFamily: SANS_STACK,
            letterSpacing: "0.18em",
          },
          props.subtitle,
        ),
  );

  return createElement(
    "svg",
    {
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      "data-vcg-operator": "vcg.art.cel-anime",
      "data-art-motif": motif,
      style: { display: "block" },
    },
    createElement(
      "defs",
      { key: "defs" },
      createElement(
        "linearGradient",
        { id: `${ns}-sky`, x1: 0, y1: 0, x2: 0.25, y2: 1 },
        createElement("stop", { offset: 0, stopColor: palette.skyTop }),
        createElement("stop", { offset: 0.52, stopColor: palette.accent }),
        createElement("stop", { offset: 1, stopColor: palette.skyBottom }),
      ),
      createElement(
        "filter",
        { id: `${ns}-halation`, x: "-60%", y: "-60%", width: "220%", height: "220%" },
        createElement("feGaussianBlur", { stdDeviation: fmt(minSide * 0.028) }),
      ),
      createElement("clipPath", { id: `${ns}-hero-clip` }, createElement("path", { d: shield })),
      ...clouds.map((cloud, index) =>
        createElement(
          "clipPath",
          { key: `cloud-clip-${index}`, id: `${ns}-cloud-${index}` },
          ...cloud.circles.map((circle, circleIndex) =>
            createElement("circle", {
              key: `clip-${circleIndex}`,
              cx: fmt(circle.cx),
              cy: fmt(circle.cy),
              r: fmt(circle.r),
            }),
          ),
        ),
      ),
    ),
    background,
    ...cloudNodes,
    hero,
    createElement(
      "g",
      {
        key: "halation",
        filter: `url(#${ns}-halation)`,
        opacity: 0.22 + 0.5 * halation,
        pointerEvents: "none",
      },
      createElement("path", {
        d: shield,
        fill: "none",
        stroke: palette.highlight,
        strokeWidth: Math.max(2, minSide * 0.01),
      }),
    ),
    sheen,
    ...particleNodes,
    createElement("g", { key: "grain" }, ...grainNodes),
    titleCard,
  );
}
