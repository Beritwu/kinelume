// FP37-content-component-pack-v1 — pure element builders for the six content
// classes (node document §6). Every builder is a deterministic function of its
// parameters (and, where a class animates, the host virtual clock frame); it
// throws nothing that depends on the environment and returns a React element the
// Remotion host materializes. ALL dynamic text is a React string child, so the
// renderer escapes it (I-6) — no `dangerouslySetInnerHTML`, no raw markup.
import type {
  ArchitectureDiagramProps,
  ArchitectureEdge,
  ArchitectureNode,
  ChartComponentProps,
  ChartSeries,
  CodeComponentProps,
  Css3dComponentProps,
  Css3dTransform,
  ImagePlacementProps,
  TerminalReplayProps,
} from "@motion/core/frame-component";
import { createElement, type ReactNode } from "react";

import { resolveImageAsset, type ImageAssetRegistry } from "./image-asset-gate.js";
import { renderEnhancedCode, renderEnhancedTerminal } from "./code-engine.js";

const MONO = '"VM JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

/** A fixed, index-addressed colour palette (deterministic, no RNG needed). */
const SERIES_PALETTE = [
  "#4fc3f7",
  "#ffb74d",
  "#81c784",
  "#ba68c8",
  "#e57373",
  "#64b5f6",
  "#ffd54f",
  "#4db6ac",
];

/* ------------------------------------------------------------ code / diff */

/** Render the typed code component (plain / typing / diff / morph + multi-skin). */
export function renderCode(props: CodeComponentProps, frame: number): ReactNode {
  return renderEnhancedCode(props, frame);
}

/* --------------------------------------------------------------- terminal */

/** Render the recorded terminal evidence (never executes anything). */
export function renderTerminal(props: TerminalReplayProps, frame: number): ReactNode {
  return renderEnhancedTerminal(props, frame);
}

/* ------------------------------------------------------------------ chart */

function scaleY(value: number, min: number, max: number, top: number, bottom: number): number {
  if (max === min) return bottom;
  return bottom - ((value - min) / (max - min)) * (bottom - top);
}

/** Render the chart as SVG (bar / line / pie), typed series + axis. */
export function renderChart(props: ChartComponentProps): ReactNode {
  const pad = 28;
  const plotW = Math.max(1, props.width - pad * 2);
  const plotH = Math.max(1, props.height - pad * 2);
  const min = props.axis.min ?? Math.min(0, ...props.series.flatMap((s) => s.values));
  const max = props.axis.max ?? Math.max(1, ...props.series.flatMap((s) => s.values));
  const children: ReactNode[] = [
    createElement("rect", {
      key: "bg",
      x: 0,
      y: 0,
      width: props.width,
      height: props.height,
      fill: props.background ?? "#0b1020",
    }),
  ];
  const colorOf = (series: ChartSeries, index: number): string =>
    series.color ?? (SERIES_PALETTE[index % SERIES_PALETTE.length] as string);

  if (props.chartType === "pie") {
    const values = props.series[0]?.values ?? [];
    const total = values.reduce((a, b) => a + b, 0) || 1;
    const cx = props.width / 2;
    const cy = props.height / 2;
    const r = Math.min(plotW, plotH) / 2;
    let angle = -Math.PI / 2;
    values.forEach((value, index) => {
      const sweep = (value / total) * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(angle + sweep);
      const y2 = cy + r * Math.sin(angle + sweep);
      const large = sweep > Math.PI ? 1 : 0;
      children.push(
        createElement("path", {
          key: `slice-${index}`,
          d: `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`,
          fill: SERIES_PALETTE[index % SERIES_PALETTE.length],
        }),
      );
      angle += sweep;
    });
  } else {
    children.push(
      createElement("line", {
        key: "axis-x",
        x1: pad,
        y1: props.height - pad,
        x2: props.width - pad,
        y2: props.height - pad,
        stroke: "#37474f",
        strokeWidth: 1,
      }),
      createElement("line", {
        key: "axis-y",
        x1: pad,
        y1: pad,
        x2: pad,
        y2: props.height - pad,
        stroke: "#37474f",
        strokeWidth: 1,
      }),
    );
    props.series.forEach((series, index) => {
      const count = Math.max(1, series.values.length);
      const step = plotW / count;
      if (props.chartType === "bar") {
        series.values.forEach((value, vi) => {
          const h = props.height - pad - scaleY(value, min, max, pad, props.height - pad);
          children.push(
            createElement("rect", {
              key: `bar-${index}-${vi}`,
              x: pad + vi * step + step * 0.15,
              y: scaleY(value, min, max, pad, props.height - pad),
              width: step * 0.7,
              height: Math.max(0, h),
              fill: colorOf(series, index),
            }),
          );
        });
      } else {
        const points = series.values
          .map(
            (value, vi) =>
              `${pad + vi * step + step / 2},${scaleY(value, min, max, pad, props.height - pad)}`,
          )
          .join(" ");
        children.push(
          createElement("polyline", {
            key: `line-${index}`,
            points,
            fill: "none",
            stroke: colorOf(series, index),
            strokeWidth: 2,
          }),
        );
      }
    });
    children.push(
      createElement(
        "text",
        {
          key: "xlabel",
          x: props.width / 2,
          y: props.height - 8,
          fill: "#90a4ae",
          fontSize: 11,
          textAnchor: "middle",
        },
        props.axis.xLabel,
      ),
      createElement(
        "text",
        {
          key: "ylabel",
          x: 12,
          y: props.height / 2,
          fill: "#90a4ae",
          fontSize: 11,
          textAnchor: "middle",
          transform: `rotate(-90 12 ${props.height / 2})`,
        },
        props.axis.yLabel,
      ),
    );
  }
  return createElement(
    "svg",
    { width: props.width, height: props.height, viewBox: `0 0 ${props.width} ${props.height}` },
    ...children,
  );
}

/* ----------------------------------------------------------- architecture */

function nodeCenter(node: ArchitectureNode): { x: number; y: number } {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

/**
 * Render the architecture diagram as SVG from a typed node/edge description.
 *
 * This REUSES the repository's existing SVG path (the FP10 `svg` component's
 * `createElement("svg", …)` shape data) — the Mermaid-style layered grammar
 * (labelled boxes joined by arrows) is reproduced from typed data, never parsed
 * from a model-authored markup string (I-1/I-6).
 */
export function renderArchitecture(props: ArchitectureDiagramProps): ReactNode {
  const byId = new Map(props.nodes.map((node) => [node.id, node]));
  const children: ReactNode[] = [
    createElement("rect", {
      key: "bg",
      x: 0,
      y: 0,
      width: props.width,
      height: props.height,
      fill: props.background ?? "#0b1020",
    }),
    createElement(
      "defs",
      { key: "defs" },
      createElement(
        "marker",
        {
          id: "content-arrow",
          markerWidth: 10,
          markerHeight: 10,
          refX: 9,
          refY: 3,
          orient: "auto",
          markerUnits: "strokeWidth",
        },
        createElement("path", { d: "M0,0 L9,3 L0,6 Z", fill: "#90a4ae" }),
      ),
    ),
  ];
  props.edges.forEach((edge: ArchitectureEdge, index) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (from === undefined || to === undefined) return;
    const a = nodeCenter(from);
    const b = nodeCenter(to);
    children.push(
      createElement("line", {
        key: `edge-${index}`,
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        stroke: "#90a4ae",
        strokeWidth: 1.5,
        markerEnd: "url(#content-arrow)",
      }),
    );
    if (edge.label !== undefined) {
      children.push(
        createElement(
          "text",
          {
            key: `edge-label-${index}`,
            x: (a.x + b.x) / 2,
            y: (a.y + b.y) / 2 - 4,
            fill: "#cfd8dc",
            fontSize: 10,
            textAnchor: "middle",
          },
          edge.label,
        ),
      );
    }
  });
  props.nodes.forEach((node, index) => {
    children.push(
      createElement("rect", {
        key: `node-${index}`,
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        rx: 6,
        fill: "#10233f",
        stroke: "#4fc3f7",
        strokeWidth: 1.5,
      }),
      createElement(
        "text",
        {
          key: `node-label-${index}`,
          x: node.x + node.width / 2,
          y: node.y + node.height / 2 + 4,
          fill: "#d7e3ff",
          fontSize: 12,
          textAnchor: "middle",
        },
        node.label,
      ),
    );
  });
  return createElement(
    "svg",
    { width: props.width, height: props.height, viewBox: `0 0 ${props.width} ${props.height}` },
    ...children,
  );
}

/* ----------------------------------------------------------- image place */

/** Render a placed CAS image (fit / crop / bounded motion). */
export function renderImagePlacement(
  props: ImagePlacementProps,
  frame: number,
  durationInFrames: number,
  registry: ImageAssetRegistry,
): ReactNode {
  const entry = resolveImageAsset(registry, props.assetHash);
  const motion = props.motion ?? { kind: "none" as const };
  const progress =
    durationInFrames > 1 ? Math.min(1, Math.max(0, frame / (durationInFrames - 1))) : 0;
  const from = motion.from ?? 0;
  const to = motion.to ?? 1;
  const t = from + (to - from) * progress;
  let transform = "none";
  if (motion.kind === "pan") transform = `translate(${(-t * 6).toFixed(3)}%, 0%) scale(1.06)`;
  else if (motion.kind === "kenburns") transform = `scale(${(1 + t * 0.12).toFixed(4)})`;
  const crop = props.crop;
  const objectPosition =
    crop === undefined
      ? "50% 50%"
      : `${((crop.x + crop.width / 2) * 100).toFixed(2)}% ${((crop.y + crop.height / 2) * 100).toFixed(2)}%`;
  return createElement(
    "div",
    {
      style: {
        width: props.width,
        height: props.height,
        overflow: "hidden",
        backgroundColor: props.background ?? "#000000",
        position: "relative",
      },
    },
    createElement("img", {
      src: entry.dataUri,
      alt: entry.id,
      style: {
        width: props.width,
        height: props.height,
        objectFit: props.fit,
        objectPosition,
        transform,
        transformOrigin: "center",
        display: "block",
      },
    }),
  );
}

/* --------------------------------------------------------------- css 3d */

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function transformAt(
  transforms: readonly Css3dTransform[],
  frame: number,
  duration: number,
): Required<Css3dTransform> {
  if (transforms.length === 0) return { rotateX: 0, rotateY: 0, rotateZ: 0, translateZ: 0 };
  const progress = duration > 1 ? Math.min(1, Math.max(0, frame / (duration - 1))) : 0;
  const scaled = progress * (transforms.length - 1);
  const index = Math.min(transforms.length - 1, Math.floor(scaled));
  const nextIndex = Math.min(transforms.length - 1, index + 1);
  const localT = scaled - index;
  const a = transforms[index] as Css3dTransform;
  const b = transforms[nextIndex] as Css3dTransform;
  return {
    rotateX: lerp(a.rotateX ?? 0, b.rotateX ?? 0, localT),
    rotateY: lerp(a.rotateY ?? 0, b.rotateY ?? 0, localT),
    rotateZ: lerp(a.rotateZ ?? 0, b.rotateZ ?? 0, localT),
    translateZ: lerp(a.translateZ ?? 0, b.translateZ ?? 0, localT),
  };
}

/** Render a bounded CSS 3D transform of a content plane. */
export function renderCss3d(
  props: Css3dComponentProps,
  frame: number,
  durationInFrames: number,
): ReactNode {
  const duration = props.durationInFrames ?? durationInFrames;
  const t = transformAt(props.transforms, frame, duration);
  const perspective = props.perspective ?? 800;
  const transform =
    `perspective(${perspective}px) ` +
    `rotateX(${t.rotateX.toFixed(3)}deg) rotateY(${t.rotateY.toFixed(3)}deg) ` +
    `rotateZ(${t.rotateZ.toFixed(3)}deg) translateZ(${t.translateZ.toFixed(3)}px)`;
  const plane = props.plane;
  return createElement(
    "div",
    {
      style: {
        width: props.width,
        height: props.height,
        boxSizing: "border-box",
        backgroundColor: props.background ?? "#0b1020",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
      },
    },
    createElement(
      "div",
      {
        style: {
          width: "70%",
          height: "70%",
          backgroundColor: plane.background ?? "#10233f",
          border: `2px solid ${plane.borderColor ?? "#4fc3f7"}`,
          color: plane.color ?? "#d7e3ff",
          fontFamily: MONO,
          fontSize: 16,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          transform,
          transformStyle: "preserve-3d",
        },
      },
      plane.text ?? "",
    ),
  );
}
