// M5-01 (RA-21) — `vcg.art.art-deco`: symmetrical Art Deco art algorithm.
//
// A radial sunburst rotates behind Chrysler-style stepped arches, metallic
// gold/brass gradients shimmer through an animated diagonal sheen, diamond
// dividers and corner filigree frame crisp centered geometric typography. All
// motion is derived from `frame`/`fps`/`tempo`; layout noise from seeded `rng`.

import type { FrameComponentRng, VcgArtDecoProps } from "@motion/core/frame-component";
import { createElement, type ReactNode } from "react";

import {
  SERIF_STACK,
  animationFrameFor,
  clamp,
  clampInt,
  fmt,
  nextRange,
  svgNamespace,
} from "./util.js";

const DEFAULT_PALETTE: VcgArtDecoProps["palette"] = Object.freeze({
  backdrop: "#0b0b10",
  gold: "#d4af37",
  brass: "#8c6d1f",
  accent: "#f5e6a8",
  ink: "#05050a",
});

function archPath(cx: number, baseY: number, half: number, archHeight: number): string {
  const top = baseY - archHeight;
  return (
    `M ${fmt(cx - half)} ${fmt(baseY)} ` +
    `L ${fmt(cx - half)} ${fmt(top + archHeight * 0.26)} ` +
    `Q ${fmt(cx - half * 0.92)} ${fmt(top + archHeight * 0.05)} ${fmt(cx - half * 0.45)} ${fmt(top + archHeight * 0.12)} ` +
    `L ${fmt(cx)} ${fmt(top)} ` +
    `L ${fmt(cx + half * 0.45)} ${fmt(top + archHeight * 0.12)} ` +
    `Q ${fmt(cx + half * 0.92)} ${fmt(top + archHeight * 0.05)} ${fmt(cx + half)} ${fmt(top + archHeight * 0.26)} ` +
    `L ${fmt(cx + half)} ${fmt(baseY)} Z`
  );
}

function diamond(
  cx: number,
  cy: number,
  radius: number,
  fill: string,
  opacity: number,
  key: string,
): ReactNode {
  return createElement("polygon", {
    key,
    points: `${fmt(cx)},${fmt(cy - radius)} ${fmt(cx + radius)},${fmt(cy)} ${fmt(cx)},${fmt(cy + radius)} ${fmt(cx - radius)},${fmt(cy)}`,
    fill,
    fillOpacity: opacity,
  });
}

export function renderVcgArtDeco(
  props: VcgArtDecoProps,
  frame: number,
  fps: number,
  rng: FrameComponentRng,
): ReactNode {
  const width = Math.max(1, props.width);
  const height = Math.max(1, props.height);
  const palette = props.palette ?? DEFAULT_PALETTE;
  const rayCount = clampInt(props.rayCount ?? 28, 6, 64);
  const archLayers = clampInt(props.archLayers ?? 4, 2, 7);
  const sheenSpeed = clamp(props.sheenSpeed ?? 1, 0, 4);
  const tempo = clamp(props.tempo ?? 1, 0.25, 3);
  const safeFps = Math.max(1, fps);
  const t = (animationFrameFor(frame) / safeFps) * tempo;
  const minSide = Math.min(width, height);
  const cx = width * 0.5;
  const baseY = height * 0.85;
  const ns = svgNamespace(
    "art-deco",
    {
      title: props.title,
      subtitle: props.subtitle,
      palette,
      rayCount,
      archLayers,
      sheenSpeed,
      tempo,
    },
    width,
    height,
  );

  const gradientShift = Math.sin(t * 1.5 * Math.max(0.2, sheenSpeed)) * 0.42;
  const rotation = t * (6 + sheenSpeed * 9);

  /* --------------------------------------------------------------- sunburst */
  const rayRadius = Math.hypot(width, height) * 0.82;
  const rays: ReactNode[] = [];
  for (let index = 0; index < rayCount; index += 1) {
    const start = (index / rayCount) * Math.PI * 2;
    const end = ((index + 0.46) / rayCount) * Math.PI * 2;
    rays.push(
      createElement("polygon", {
        key: `ray-${index}`,
        points: `0,0 ${fmt(Math.cos(start) * rayRadius)},${fmt(Math.sin(start) * rayRadius)} ${fmt(Math.cos(end) * rayRadius)},${fmt(Math.sin(end) * rayRadius)}`,
        fill: index % 2 === 0 ? palette.gold : palette.brass,
        fillOpacity: index % 2 === 0 ? 0.2 : 0.1,
      }),
    );
  }

  const ringNodes: ReactNode[] = [];
  for (let index = 0; index < 3; index += 1) {
    ringNodes.push(
      createElement("circle", {
        key: `ring-${index}`,
        cx,
        cy: height * 0.45,
        r: minSide * (0.19 + index * 0.085),
        fill: "none",
        stroke: index === 1 ? palette.accent : palette.gold,
        strokeOpacity: index === 2 ? 0.28 : 0.2,
        strokeWidth: Math.max(0.8, minSide * 0.0035),
        strokeDasharray:
          index === 2 ? `${fmt(minSide * 0.012)} ${fmt(minSide * 0.018)}` : undefined,
      }),
    );
  }

  /* ------------------------------------------------------------ deco arches */
  const archNodes: ReactNode[] = [];
  for (let index = 0; index < archLayers; index += 1) {
    const half = width * (0.39 - index * 0.049);
    const archHeight = height * (0.52 - index * 0.058);
    const top = baseY - archHeight;
    archNodes.push(
      createElement("path", {
        key: `arch-${index}`,
        d: archPath(cx, baseY, half, archHeight),
        fill: index === archLayers - 1 ? palette.ink : "none",
        fillOpacity: index === archLayers - 1 ? 0.28 : 0,
        stroke: index % 2 === 0 ? palette.gold : palette.accent,
        strokeOpacity: index === 0 ? 0.95 : 0.62,
        strokeWidth: Math.max(1.2, minSide * (index === 0 ? 0.008 : 0.005)),
        strokeLinejoin: "round",
      }),
      createElement("path", {
        key: `arch-sheen-${index}`,
        d: archPath(cx, baseY, half * 0.94, archHeight * 0.96),
        fill: "none",
        stroke: `url(#${ns}-metal)`,
        strokeOpacity: 0.7,
        strokeWidth: Math.max(0.8, minSide * 0.0035),
      }),
      createElement("polyline", {
        key: `chevron-${index}`,
        points: `${fmt(cx - half * 0.5)},${fmt(baseY - archHeight * 0.3)} ${fmt(cx)},${fmt(baseY - archHeight * 0.42)} ${fmt(cx + half * 0.5)},${fmt(baseY - archHeight * 0.3)}`,
        fill: "none",
        stroke: palette.gold,
        strokeOpacity: 0.55,
        strokeWidth: Math.max(0.8, minSide * 0.003),
      }),
      createElement("line", {
        key: `chevron-base-${index}`,
        x1: fmt(cx - half * 0.62),
        y1: fmt(baseY - archHeight * 0.2),
        x2: fmt(cx + half * 0.62),
        y2: fmt(baseY - archHeight * 0.2),
        stroke: palette.brass,
        strokeOpacity: 0.5,
        strokeWidth: Math.max(0.7, minSide * 0.0025),
      }),
      createElement("circle", {
        key: `keystone-${index}`,
        cx,
        cy: top + archHeight * 0.08,
        r: Math.max(1.6, minSide * 0.008),
        fill: palette.accent,
        fillOpacity: 0.85,
      }),
    );
  }

  /* --------------------------------------------------- sheen & filigree */
  const sheenShift = Math.sin(t * 1.15 * Math.max(0.15, sheenSpeed)) * width * 0.55;
  const sheen = createElement(
    "g",
    {
      key: "diagonal-sheen",
      transform: `rotate(-28 ${fmt(cx)} ${fmt(height * 0.5)}) translate(${fmt(sheenShift)} 0)`,
      pointerEvents: "none",
    },
    createElement("polygon", {
      points: `${fmt(width * 0.12)},${fmt(-height)} ${fmt(width * 0.26)},${fmt(-height)} ${fmt(width * 0.38)},${fmt(height * 2)} ${fmt(width * 0.24)},${fmt(height * 2)}`,
      fill: palette.accent,
      fillOpacity: 0.07,
    }),
    createElement("polygon", {
      points: `${fmt(width * 0.3)},${fmt(-height)} ${fmt(width * 0.34)},${fmt(-height)} ${fmt(width * 0.46)},${fmt(height * 2)} ${fmt(width * 0.42)},${fmt(height * 2)}`,
      fill: palette.gold,
      fillOpacity: 0.1,
    }),
  );

  const cornerSize = Math.min(width, height) * 0.13;
  const filigreePaths = [
    `M 0 ${fmt(cornerSize)} L 0 0 L ${fmt(cornerSize)} 0`,
    `M ${fmt(width - cornerSize)} 0 L ${fmt(width)} 0 L ${fmt(width)} ${fmt(cornerSize)}`,
    `M 0 ${fmt(height - cornerSize)} L 0 ${fmt(height)} L ${fmt(cornerSize)} ${fmt(height)}`,
    `M ${fmt(width - cornerSize)} ${fmt(height)} L ${fmt(width)} ${fmt(height)} L ${fmt(width)} ${fmt(height - cornerSize)}`,
  ];
  const filigree = createElement(
    "g",
    { key: "filigree", fill: "none", stroke: palette.gold, strokeOpacity: 0.6 },
    ...filigreePaths.flatMap((d, index) => {
      const dx = (index === 1 || index === 3 ? -1 : 1) * minSide * 0.025;
      const dy = (index >= 2 ? -1 : 1) * minSide * 0.025;
      return [
        createElement("path", {
          key: `corner-${index}`,
          d,
          strokeWidth: Math.max(1, minSide * 0.0045),
        }),
        createElement("path", {
          key: `corner-inner-${index}`,
          d,
          strokeWidth: Math.max(0.6, minSide * 0.002),
          transform: `translate(${fmt(dx)} ${fmt(dy)})`,
          strokeOpacity: 0.35,
        }),
      ];
    }),
  );

  /* -------------------------------------------------------------- diamonds */
  const dividerY = height * 0.6;
  const diamondNodes: ReactNode[] = [];
  for (let index = 0; index < 5; index += 1) {
    const radius = minSide * (index === 2 ? 0.018 : 0.011);
    const x = cx + (index - 2) * minSide * 0.085;
    diamondNodes.push(
      diamond(
        x,
        dividerY,
        radius,
        index % 2 === 0 ? palette.gold : palette.accent,
        0.9,
        `divider-${index}`,
      ),
    );
    if (index < 4) {
      const lineX = cx + (index - 1.5) * minSide * 0.085;
      diamondNodes.push(
        createElement("line", {
          key: `divider-line-${index}`,
          x1: fmt(lineX - minSide * 0.028),
          y1: fmt(dividerY),
          x2: fmt(lineX + minSide * 0.028),
          y2: fmt(dividerY),
          stroke: palette.brass,
          strokeOpacity: 0.65,
          strokeWidth: Math.max(0.7, minSide * 0.002),
        }),
      );
    }
  }

  /* ------------------------------------------------------------ typography */
  const titleFont = clamp(width * 0.06, 16, 82);
  const subtitleFont = clamp(width * 0.019, 8, 24);
  const titleY = height * 0.43;
  const subtitleY = height * 0.52;
  const lineSpan = minSide * 0.11;

  const typography = createElement(
    "g",
    { key: "typography" },
    createElement(
      "text",
      {
        x: cx + minSide * 0.004,
        y: titleY + minSide * 0.005,
        textAnchor: "middle",
        fill: palette.ink,
        fontSize: fmt(titleFont),
        fontWeight: 700,
        fontFamily: SERIF_STACK,
        letterSpacing: "0.09em",
      },
      props.title.toUpperCase(),
    ),
    createElement(
      "text",
      {
        x: cx,
        y: titleY,
        textAnchor: "middle",
        fill: `url(#${ns}-gold-text)`,
        stroke: palette.gold,
        strokeWidth: Math.max(0.6, minSide * 0.0018),
        fontSize: fmt(titleFont),
        fontWeight: 700,
        fontFamily: SERIF_STACK,
        letterSpacing: "0.09em",
      },
      props.title.toUpperCase(),
    ),
    createElement("line", {
      x1: fmt(cx - lineSpan - minSide * 0.06),
      y1: subtitleY,
      x2: fmt(cx - lineSpan * 0.35),
      y2: subtitleY,
      stroke: palette.gold,
      strokeOpacity: 0.8,
      strokeWidth: Math.max(0.8, minSide * 0.0025),
    }),
    createElement("line", {
      x1: fmt(cx + lineSpan * 0.35),
      y1: subtitleY,
      x2: fmt(cx + lineSpan + minSide * 0.06),
      y2: subtitleY,
      stroke: palette.gold,
      strokeOpacity: 0.8,
      strokeWidth: Math.max(0.8, minSide * 0.0025),
    }),
    diamond(
      cx - lineSpan - minSide * 0.06,
      subtitleY,
      minSide * 0.009,
      palette.accent,
      0.9,
      "sub-diamond-l",
    ),
    diamond(
      cx + lineSpan + minSide * 0.06,
      subtitleY,
      minSide * 0.009,
      palette.accent,
      0.9,
      "sub-diamond-r",
    ),
    props.subtitle === undefined
      ? null
      : createElement(
          "text",
          {
            x: cx,
            y: subtitleY,
            textAnchor: "middle",
            fill: palette.accent,
            fontSize: fmt(subtitleFont),
            fontWeight: 600,
            fontFamily: SERIF_STACK,
            letterSpacing: "0.34em",
            dominantBaseline: "middle",
          },
          props.subtitle.toUpperCase(),
        ),
    createElement("line", {
      x1: fmt(cx - width * 0.16),
      y1: fmt(height * 0.64),
      x2: fmt(cx + width * 0.16),
      y2: fmt(height * 0.64),
      stroke: palette.brass,
      strokeOpacity: 0.55,
      strokeWidth: Math.max(0.8, minSide * 0.002),
    }),
  );

  /* -------------------------------------------------------- decorative nodes */
  const sparkleNodes: ReactNode[] = [];
  for (let index = 0; index < 18; index += 1) {
    const angle = nextRange(rng, 0, Math.PI * 2);
    const radius = minSide * nextRange(rng, 0.22, 0.46);
    const size = minSide * nextRange(rng, 0.003, 0.007);
    const pulse = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(t * 2 + index));
    sparkleNodes.push(
      createElement("circle", {
        key: `sparkle-${index}`,
        cx: fmt(cx + Math.cos(angle) * radius),
        cy: fmt(height * 0.45 + Math.sin(angle) * radius),
        r: fmt(size),
        fill: palette.accent,
        fillOpacity: pulse,
      }),
    );
  }

  return createElement(
    "svg",
    {
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      "data-vcg-operator": "vcg.art.art-deco",
      "data-art-rays": String(rayCount),
      style: { display: "block" },
    },
    createElement(
      "defs",
      { key: "defs" },
      createElement(
        "radialGradient",
        { id: `${ns}-bg`, cx: "50%", cy: "42%", r: "78%" },
        createElement("stop", { offset: 0, stopColor: palette.brass, stopOpacity: 0.55 }),
        createElement("stop", { offset: 0.45, stopColor: palette.backdrop }),
        createElement("stop", { offset: 1, stopColor: palette.ink }),
      ),
      createElement(
        "linearGradient",
        {
          id: `${ns}-metal`,
          x1: 0,
          y1: 0,
          x2: 1,
          y2: 0.25,
          gradientTransform: `translate(${fmt(gradientShift)} 0)`,
        },
        createElement("stop", { offset: 0, stopColor: palette.brass }),
        createElement("stop", { offset: 0.3, stopColor: palette.gold }),
        createElement("stop", { offset: 0.5, stopColor: palette.accent }),
        createElement("stop", { offset: 0.7, stopColor: palette.gold }),
        createElement("stop", { offset: 1, stopColor: palette.brass }),
      ),
      createElement(
        "linearGradient",
        { id: `${ns}-gold-text`, x1: 0, y1: 0, x2: 1, y2: 0.4 },
        createElement("stop", { offset: 0, stopColor: palette.accent }),
        createElement("stop", { offset: 0.5, stopColor: palette.gold }),
        createElement("stop", { offset: 1, stopColor: palette.accent }),
      ),
    ),
    createElement("rect", { key: "bg", x: 0, y: 0, width, height, fill: `url(#${ns}-bg)` }),
    createElement(
      "g",
      {
        key: "sunburst",
        transform: `translate(${fmt(cx)} ${fmt(height * 0.45)}) rotate(${fmt(rotation, 2)})`,
      },
      ...rays,
    ),
    ...ringNodes,
    ...archNodes,
    filigree,
    sheen,
    createElement("g", { key: "sparkles" }, ...sparkleNodes),
    ...diamondNodes,
    typography,
  );
}
