// ACR-HOST-COMPOSITE-001 — Frame-pure React/SVG renderers for Phase 2A 2D/Motion operators.
//
// Zero network access (`I-7`), zero wall-clock reads, zero `Math.random()`, zero raw HTML
// injection (`I-6` — every string is passed as an escaped React text child).

import type {
  VcgAnimatedChartProps,
  VcgKineticTypeProps,
  VcgKineticUnit,
  VcgPaperIllustratedProps,
  VcgParticleAnalytic2dProps,
  VcgUiShowcaseProps,
  VcgVectorPathMorphProps,
} from "@motion/core/frame-component";
import { createElement, type ReactNode } from "react";

import {
  resolveImageAsset,
  type ImageAssetRegistry,
} from "../content-components/image-asset-gate.js";
import {
  buildMonotoneCubicPath,
  buildPresetCubicContour,
  clamp01,
  computeNiceTicks,
  criticallyDampedSpring,
  easeInOutCubic,
  easeOutCubic,
  lerpOklabHex,
  morphContoursToPath,
} from "./math.js";

const SANS_STACK =
  "'Inter', 'Noto Sans CJK SC', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
const MONO_STACK = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const CHART_PALETTE = [
  "#38bdf8",
  "#f59e0b",
  "#10b981",
  "#a855f7",
  "#ec4899",
  "#60a5fa",
  "#fbbf24",
  "#34d399",
] as const;

/* ------------------------------------------- VCG-01: vcg.vector.path-morph */

export function renderVcgVectorPathMorph(props: VcgVectorPathMorphProps, frame: number): ReactNode {
  const morphSpan = Math.max(1, props.morphFrames ?? props.durationInFrames ?? 45);
  const progress = criticallyDampedSpring(frame / morphSpan, 7.5);
  const cx = props.width * 0.5;
  const cy = props.height * 0.5;
  const radius = Math.max(8, Math.min(props.width, props.height) * 0.36);

  const fromContour = buildPresetCubicContour(props.fromShape, cx, cy, radius);
  const toContour = buildPresetCubicContour(props.toShape, cx, cy, radius);
  const { d, totalLength } = morphContoursToPath(fromContour, toContour, progress);

  const fill = lerpOklabHex(props.fromFill ?? "#38bdf8", props.toFill ?? "#a855f7", progress);
  const strokeColor = props.strokeColor ?? "#f8fafc";
  const strokeWidth = props.strokeWidth ?? 3;
  const trimStart = clamp01(props.trimStart ?? 0);
  const trimEnd = clamp01(props.trimEnd ?? 1);
  const visibleArc = Math.max(0, (trimEnd - trimStart) * totalLength);
  const dashArray = `${visibleArc.toFixed(2)} ${Math.max(1, totalLength).toFixed(2)}`;
  const dashOffset = (-trimStart * totalLength).toFixed(2);

  return createElement(
    "svg",
    {
      width: props.width,
      height: props.height,
      viewBox: `0 0 ${props.width} ${props.height}`,
      style: { display: "block" },
    },
    props.background !== undefined
      ? createElement("rect", {
          key: "bg",
          x: 0,
          y: 0,
          width: props.width,
          height: props.height,
          fill: props.background,
        })
      : null,
    createElement("circle", {
      key: "halo",
      cx,
      cy,
      r: radius * (1.06 + 0.06 * Math.sin(progress * Math.PI)),
      fill: "none",
      stroke: fill,
      strokeOpacity: 0.22,
      strokeWidth: Math.max(1, strokeWidth * 0.65),
    }),
    createElement("path", {
      key: "morph-fill",
      d,
      fill,
      fillOpacity: 0.28 + 0.54 * easeOutCubic(trimEnd - trimStart),
      stroke: "none",
    }),
    strokeWidth > 0
      ? createElement("path", {
          key: "morph-stroke",
          d,
          fill: "none",
          stroke: strokeColor,
          strokeWidth,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          strokeDasharray: dashArray,
          strokeDashoffset: dashOffset,
        })
      : null,
  );
}

/* ---------------------------------------------- VCG-02: vcg.type.kinetic */

function segmentTextDeterministic(text: string, unit: VcgKineticUnit): readonly string[] {
  if (unit === "line") {
    return text.split("\n");
  }
  const SegCtor = (
    Intl as unknown as {
      Segmenter?: new (
        locale: string,
        opts: { granularity: "grapheme" | "word" },
      ) => { segment(input: string): Iterable<{ segment: string }> };
    }
  ).Segmenter;
  if (typeof SegCtor === "function") {
    const seg = new SegCtor("und", { granularity: unit });
    const out: string[] = [];
    for (const item of seg.segment(text)) {
      out.push(item.segment);
    }
    return out;
  }
  return unit === "word" ? text.split(/(\s+)/).filter((s) => s.length > 0) : Array.from(text);
}

export function renderVcgKineticType(props: VcgKineticTypeProps, frame: number): ReactNode {
  const unit = props.splitUnit ?? "word";
  const stagger = props.staggerFrames ?? 2;
  const revealFrames = Math.max(1, props.revealFrames ?? 14);
  const fontSize = props.fontSize ?? 44;
  const fontWeight = props.fontWeight ?? 700;
  const align = props.align ?? "left";
  const color = props.color ?? "#f8fafc";
  const accentColor = props.accentColor ?? "#38bdf8";

  const tokens = segmentTextDeterministic(props.headline, unit);
  let visibleIndex = 0;
  const tokenNodes: ReactNode[] = tokens.map((token, idx) => {
    const isSpace = /^\s+$/.test(token);
    const order = isSpace ? visibleIndex : visibleIndex++;
    const localProgress = easeOutCubic((frame - order * stagger) / revealFrames);
    const translateY = (1 - localProgress) * (fontSize * 0.62);

    if (unit === "line") {
      return createElement(
        "div",
        {
          key: `ln-${idx}`,
          style: {
            overflow: "hidden",
            paddingBottom: "0.24em", // Descender-safe clip box (`VCG-02` g/j/p/q/y protection)
          },
        },
        createElement(
          "div",
          {
            style: {
              transform: `translateY(${translateY.toFixed(2)}px)`,
              opacity: localProgress,
            },
          },
          token,
        ),
      );
    }

    return createElement(
      "span",
      {
        key: `tk-${idx}`,
        style: {
          display: "inline-block",
          overflow: "hidden",
          verticalAlign: "bottom",
          paddingBottom: "0.24em",
          marginBottom: "-0.24em",
          whiteSpace: "pre",
        },
      },
      createElement(
        "span",
        {
          style: {
            display: "inline-block",
            transform: `translateY(${translateY.toFixed(2)}px)`,
            opacity: isSpace ? 1 : localProgress,
          },
        },
        token,
      ),
    );
  });

  const subProgress = easeOutCubic((frame - Math.min(18, visibleIndex * stagger * 0.5)) / 14);

  let counterNode: ReactNode = null;
  if (props.counter !== undefined) {
    const span = Math.max(1, props.durationInFrames ?? 45);
    const cp = easeOutCubic(frame / Math.max(12, span * 0.72));
    const currentVal = props.counter.from + (props.counter.to - props.counter.from) * cp;
    const decimals = props.counter.decimals ?? 0;
    const formatted = `${props.counter.prefix ?? ""}${currentVal.toFixed(decimals)}${props.counter.suffix ?? ""}`;
    counterNode = createElement(
      "div",
      {
        key: "counter",
        style: {
          marginTop: `${Math.round(fontSize * 0.22)}px`,
          fontFamily: MONO_STACK,
          fontVariantNumeric: "tabular-nums",
          fontFeatureSettings: '"tnum" 1',
          fontSize: `${Math.round(fontSize * 0.92)}px`,
          fontWeight: 800,
          color: accentColor,
          letterSpacing: "-0.02em",
        },
      },
      formatted,
    );
  }

  const justify = align === "center" ? "center" : align === "right" ? "flex-end" : "flex-start";

  return createElement(
    "div",
    {
      style: {
        width: props.width,
        height: props.height,
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        alignItems: justify,
        textAlign: align,
        padding: "12px 18px",
        ...(props.logoAssetHash
          ? { paddingRight: Math.min(128, Math.round(props.width * 0.22)) }
          : {}),
        backgroundColor: props.background ?? "transparent",
        fontFamily: props.fontAssetHash ? `vm-brand-${props.fontAssetHash.slice(7)}` : SANS_STACK,
        color,
        overflow: "hidden",
      },
    },
    createElement(
      "div",
      {
        key: "headline",
        style: {
          fontSize: `${fontSize}px`,
          fontWeight,
          lineHeight: 1.16,
          letterSpacing: "-0.025em",
        },
      },
      ...tokenNodes,
    ),
    props.subhead !== undefined
      ? createElement(
          "div",
          {
            key: "subhead",
            style: {
              marginTop: `${Math.round(fontSize * 0.2)}px`,
              fontSize: `${Math.max(12, Math.round(fontSize * 0.38))}px`,
              fontWeight: 500,
              color: "rgba(226, 232, 240, 0.78)",
              opacity: subProgress,
              transform: `translateY(${((1 - subProgress) * 10).toFixed(2)}px)`,
            },
          },
          props.subhead,
        )
      : null,
    counterNode,
  );
}

/* ------------------------------------------ VCG-03: vcg.chart.animated */

function formatAxisNumber(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 1_000 && Number.isInteger(n / 100)) return `${(n / 1_000).toFixed(1)}k`;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export function renderVcgAnimatedChart(props: VcgAnimatedChartProps, frame: number): ReactNode {
  const padLeft = Math.max(44, Math.round(props.width * 0.085));
  const padRight = Math.max(24, Math.round(props.width * 0.04));
  const padTop = Math.max(28, Math.round(props.height * 0.09));
  const padBottom = Math.max(40, Math.round(props.height * 0.13));
  const plotW = Math.max(16, props.width - padLeft - padRight);
  const plotH = Math.max(16, props.height - padTop - padBottom);
  const bottomY = padTop + plotH;

  const allValues = props.series.flatMap((s) => s.values);
  const rawMin =
    props.chartType === "bar"
      ? Math.min(0, props.axis.min ?? 0, ...allValues)
      : (props.axis.min ?? Math.min(0, ...allValues));
  const rawMax = props.axis.max ?? Math.max(1, ...allValues);
  const nice = computeNiceTicks(rawMin, rawMax, 5);
  const yMin = props.axis.min ?? nice.min;
  const yMax = props.axis.max ?? nice.max;
  const mapY = (v: number): number =>
    yMax === yMin ? bottomY : bottomY - ((v - yMin) / (yMax - yMin)) * plotH;
  const zeroY = mapY(Math.max(yMin, Math.min(yMax, 0)));

  const revealSpan = Math.max(1, props.revealFrames ?? 36);
  const showGrid = props.showGrid ?? true;
  const showValues = props.showValueLabels ?? true;
  const labelFont = Math.max(10, Math.min(14, Math.round(props.height * 0.032)));

  const svgNodes: ReactNode[] = [];
  if (props.background !== undefined) {
    svgNodes.push(
      createElement("rect", {
        key: "bg",
        x: 0,
        y: 0,
        width: props.width,
        height: props.height,
        rx: 14,
        fill: props.background,
      }),
    );
  }

  // Gridlines & nice Y ticks (`tabular-nums`)
  for (const [ti, tick] of nice.ticks.entries()) {
    if (tick < yMin - 1e-6 || tick > yMax + 1e-6) continue;
    const ty = mapY(tick);
    if (showGrid) {
      svgNodes.push(
        createElement("line", {
          key: `grid-${ti}`,
          x1: padLeft,
          y1: ty,
          x2: padLeft + plotW,
          y2: ty,
          stroke: "rgba(148, 163, 184, 0.16)",
          strokeDasharray: tick === 0 ? undefined : "4 4",
          strokeWidth: tick === 0 ? 1.5 : 1,
        }),
      );
    }
    svgNodes.push(
      createElement(
        "text",
        {
          key: `ytick-${ti}`,
          x: padLeft - 8,
          y: ty + labelFont * 0.34,
          textAnchor: "end",
          fill: "#94a3b8",
          fontSize: labelFont,
          fontFamily: MONO_STACK,
          style: { fontVariantNumeric: "tabular-nums" },
        },
        formatAxisNumber(tick),
      ),
    );
  }

  const maxPoints = Math.max(1, ...props.series.map((s) => s.values.length));
  const categories =
    props.categories ?? Array.from({ length: maxPoints }, (_, idx) => `#${idx + 1}`);

  // X-axis category labels
  for (let i = 0; i < maxPoints; i += 1) {
    const cx =
      props.chartType === "bar"
        ? padLeft + ((i + 0.5) / maxPoints) * plotW
        : padLeft + (i / Math.max(1, maxPoints - 1)) * plotW;
    svgNodes.push(
      createElement(
        "text",
        {
          key: `xcat-${i}`,
          x: cx,
          y: bottomY + labelFont + 8,
          textAnchor: "middle",
          fill: "#cbd5e1",
          fontSize: labelFont,
          fontFamily: SANS_STACK,
        },
        categories[i] ?? `#${i + 1}`,
      ),
    );
  }

  let calloutAnchor: { x: number; y: number; color: string } | null = null;

  if (props.chartType === "bar") {
    const groupW = plotW / maxPoints;
    const barW = Math.max(4, (groupW * 0.68) / Math.max(1, props.series.length));
    props.series.forEach((series, si) => {
      const color = series.color ?? CHART_PALETTE[si % CHART_PALETTE.length]!;
      series.values.forEach((val, pi) => {
        const staggerDelay = pi * 2.5 + si * 1.5;
        const p = criticallyDampedSpring((frame - staggerDelay) / revealSpan, 8);
        const currentVal = val * p;
        const targetY = mapY(currentVal);
        const top = Math.min(zeroY, targetY);
        const h = Math.max(1, Math.abs(zeroY - targetY));
        const x = padLeft + pi * groupW + (groupW - barW * props.series.length) * 0.5 + si * barW;

        svgNodes.push(
          createElement("rect", {
            key: `bar-${si}-${pi}`,
            x,
            y: top,
            width: Math.max(2, barW - 3),
            height: h,
            rx: Math.min(6, barW * 0.25),
            fill: color,
          }),
        );

        if (showValues && p > 0.35) {
          svgNodes.push(
            createElement(
              "text",
              {
                key: `bval-${si}-${pi}`,
                x: x + Math.max(2, barW - 3) * 0.5,
                y: top - 6,
                textAnchor: "middle",
                fill: "#f1f5f9",
                opacity: clamp01((p - 0.35) / 0.5),
                fontSize: Math.max(9, labelFont - 1),
                fontFamily: MONO_STACK,
                style: { fontVariantNumeric: "tabular-nums" },
              },
              formatAxisNumber(val * p),
            ),
          );
        }

        if (props.callout?.seriesIndex === si && props.callout.pointIndex === pi) {
          calloutAnchor = { x: x + (barW - 3) * 0.5, y: top, color };
        }
      });
    });
  } else {
    const revealP = easeOutCubic(frame / revealSpan);
    props.series.forEach((series, si) => {
      const color = series.color ?? CHART_PALETTE[si % CHART_PALETTE.length]!;
      const pts = series.values.map((val, pi) => ({
        x: padLeft + (pi / Math.max(1, series.values.length - 1)) * plotW,
        y: mapY(val),
      }));
      const smooth = props.smoothCurve ?? true;
      const curve = smooth
        ? buildMonotoneCubicPath(pts)
        : {
            d: pts
              .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${pt.x.toFixed(2)} ${pt.y.toFixed(2)}`)
              .join(" "),
            totalLength: pts.reduce(
              (acc, pt, idx) =>
                idx === 0 ? 0 : acc + Math.hypot(pt.x - pts[idx - 1]!.x, pt.y - pts[idx - 1]!.y),
              0,
            ),
          };

      if (props.chartType === "area" && pts.length >= 2) {
        const firstPt = pts[0]!;
        const lastPt = pts[pts.length - 1]!;
        const areaD = `${curve.d} L ${lastPt.x.toFixed(2)} ${zeroY.toFixed(2)} L ${firstPt.x.toFixed(2)} ${zeroY.toFixed(2)} Z`;
        svgNodes.push(
          createElement("path", {
            key: `area-${si}`,
            d: areaD,
            fill: color,
            fillOpacity: 0.18 * revealP,
          }),
        );
      }

      const len = Math.max(1, curve.totalLength);
      svgNodes.push(
        createElement("path", {
          key: `line-${si}`,
          d: curve.d,
          fill: "none",
          stroke: color,
          strokeWidth: 3,
          strokeLinecap: "round",
          strokeDasharray: `${(len * revealP).toFixed(2)} ${len.toFixed(2)}`,
        }),
      );

      pts.forEach((pt, pi) => {
        const dotAppear = clamp01((revealP - pi / Math.max(1, pts.length)) * 3);
        if (dotAppear > 0) {
          svgNodes.push(
            createElement("circle", {
              key: `pt-${si}-${pi}`,
              cx: pt.x,
              cy: pt.y,
              r: 4 * dotAppear,
              fill: "#0f172a",
              stroke: color,
              strokeWidth: 2.2,
            }),
          );
        }
        if (props.callout?.seriesIndex === si && props.callout.pointIndex === pi) {
          calloutAnchor = { x: pt.x, y: pt.y, color };
        }
      });
    });
  }

  // Axis titles
  svgNodes.push(
    createElement(
      "text",
      {
        key: "axis-y",
        x: padLeft,
        y: Math.max(14, padTop - 10),
        fill: "#94a3b8",
        fontSize: labelFont,
        fontWeight: 600,
        fontFamily: SANS_STACK,
      },
      props.axis.yLabel,
    ),
    createElement(
      "text",
      {
        key: "axis-x",
        x: padLeft + plotW,
        y: props.height - 8,
        textAnchor: "end",
        fill: "#64748b",
        fontSize: Math.max(9, labelFont - 1),
        fontFamily: SANS_STACK,
      },
      props.axis.xLabel,
    ),
  );

  // Optional Callout Badge
  if (props.callout !== undefined && calloutAnchor !== null) {
    const anchor = calloutAnchor as { x: number; y: number; color: string };
    const cp = easeOutCubic((frame - revealSpan * 0.55) / 12);
    if (cp > 0.02) {
      const badgeW = Math.min(plotW * 0.55, Math.max(84, props.callout.label.length * 7.5 + 20));
      const badgeH = 24;
      const bx = Math.max(padLeft, Math.min(padLeft + plotW - badgeW, anchor.x - badgeW * 0.5));
      const by = Math.max(6, anchor.y - badgeH - 12);
      svgNodes.push(
        createElement(
          "g",
          { key: "callout", opacity: cp },
          createElement("rect", {
            x: bx,
            y: by,
            width: badgeW,
            height: badgeH,
            rx: 6,
            fill: "#1e293b",
            stroke: anchor.color,
            strokeWidth: 1.5,
          }),
          createElement(
            "text",
            {
              x: bx + badgeW * 0.5,
              y: by + 16,
              textAnchor: "middle",
              fill: "#f8fafc",
              fontSize: Math.max(10, labelFont - 1),
              fontWeight: 600,
              fontFamily: SANS_STACK,
            },
            props.callout.label,
          ),
        ),
      );
    }
  }

  return createElement(
    "svg",
    {
      width: props.width,
      height: props.height,
      viewBox: `0 0 ${props.width} ${props.height}`,
      style: { display: "block" },
    },
    ...svgNodes,
  );
}

/* ------------------------------------------- VCG-09: vcg.ui.showcase */

export function renderVcgUiShowcase(
  props: VcgUiShowcaseProps,
  frame: number,
  registry: ImageAssetRegistry,
): ReactNode {
  const chrome = props.chrome ?? "macos";
  const accent = props.accentColor ?? "#38bdf8";
  const headerH = chrome === "minimal" ? 28 : 34;
  const bodyH = Math.max(20, props.height - headerH);
  const enterP = easeOutCubic(frame / 16);

  let bodyContent: ReactNode;
  if (props.assetHash !== undefined) {
    const entry = resolveImageAsset(registry, props.assetHash);
    bodyContent = createElement("img", {
      src: entry.dataUri,
      alt: props.title,
      style: {
        width: "100%",
        height: "100%",
        objectFit: "cover",
        display: "block",
      },
    });
  } else {
    // Crisp procedural SaaS telemetry dashboard skeleton
    const cardPad = Math.max(10, Math.round(props.width * 0.04));
    bodyContent = createElement(
      "div",
      {
        style: {
          width: "100%",
          height: "100%",
          boxSizing: "border-box",
          padding: `${cardPad}px`,
          display: "flex",
          flexDirection: "column",
          gap: "10px",
          background: "linear-gradient(160deg, #0f172a 0%, #111827 100%)",
        },
      },
      createElement(
        "div",
        {
          key: "subtitle-row",
          style: {
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            fontSize: "12px",
            color: "#94a3b8",
          },
        },
        createElement("span", null, props.subtitle ?? "Realtime Pipeline Health"),
        createElement(
          "span",
          {
            style: {
              padding: "2px 8px",
              borderRadius: "999px",
              backgroundColor: "rgba(56, 189, 248, 0.14)",
              color: accent,
              fontFamily: MONO_STACK,
              fontSize: "11px",
            },
          },
          "LIVE · 99.98%",
        ),
      ),
      createElement(
        "div",
        {
          key: "metric-cards",
          style: { display: "flex", gap: "8px", flex: "1 1 auto" },
        },
        ...[0, 1, 2].map((idx) =>
          createElement(
            "div",
            {
              key: `mc-${idx}`,
              style: {
                flex: 1,
                borderRadius: "8px",
                padding: "10px",
                backgroundColor: "rgba(30, 41, 59, 0.72)",
                border: `1px solid ${idx === 1 ? accent : "rgba(148, 163, 184, 0.16)"}`,
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
              },
            },
            createElement(
              "div",
              { style: { fontSize: "10px", color: "#94a3b8" } },
              idx === 0 ? "Throughput" : idx === 1 ? "Net Retention" : "Latency p95",
            ),
            createElement(
              "div",
              {
                style: {
                  fontSize: "16px",
                  fontWeight: 700,
                  color: "#f8fafc",
                  fontFamily: MONO_STACK,
                  fontVariantNumeric: "tabular-nums",
                },
              },
              idx === 0 ? "14.2k/s" : idx === 1 ? "138.4%" : "18ms",
            ),
          ),
        ),
      ),
    );
  }

  // Spotlight focusBox overlay (normalized [0, 1] inside body)
  let spotlightNode: ReactNode = null;
  if (props.focusBox !== undefined) {
    const fb = props.focusBox;
    const spotP = easeInOutCubic((frame - 8) / 16);
    if (spotP > 0.01) {
      const fx = fb.x * props.width;
      const fy = fb.y * bodyH;
      const fw = fb.width * props.width;
      const fh = fb.height * bodyH;
      spotlightNode = createElement(
        "svg",
        {
          key: "spotlight",
          width: props.width,
          height: bodyH,
          style: { position: "absolute", left: 0, top: headerH, pointerEvents: "none" },
        },
        // 4 surround dimming bands (zero SVG mask ID collision across layers!)
        createElement("rect", {
          x: 0,
          y: 0,
          width: props.width,
          height: fy,
          fill: "#020617",
          fillOpacity: 0.48 * spotP,
        }),
        createElement("rect", {
          x: 0,
          y: fy + fh,
          width: props.width,
          height: Math.max(0, bodyH - fy - fh),
          fill: "#020617",
          fillOpacity: 0.48 * spotP,
        }),
        createElement("rect", {
          x: 0,
          y: fy,
          width: fx,
          height: fh,
          fill: "#020617",
          fillOpacity: 0.48 * spotP,
        }),
        createElement("rect", {
          x: fx + fw,
          y: fy,
          width: Math.max(0, props.width - fx - fw),
          height: fh,
          fill: "#020617",
          fillOpacity: 0.48 * spotP,
        }),
        createElement("rect", {
          x: fx,
          y: fy,
          width: fw,
          height: fh,
          rx: 8,
          fill: "none",
          stroke: accent,
          strokeWidth: 2,
          strokeOpacity: spotP,
        }),
      );
    }
  }

  // Cursor trajectory + click ripple (`VCG-09`)
  let cursorNode: ReactNode = null;
  if (props.cursorFrom !== undefined || props.cursorTo !== undefined) {
    const fromPt = props.cursorFrom ?? props.cursorTo ?? { x: 0.8, y: 0.8 };
    const toPt = props.cursorTo ?? fromPt;
    const clickFrame = props.clickAtFrame ?? 24;
    const moveT = easeInOutCubic(frame / Math.max(1, clickFrame));
    // Slight arc control point for natural human cursor trajectory
    const midX = (fromPt.x + toPt.x) * 0.5 + (toPt.y - fromPt.y) * 0.12;
    const midY = (fromPt.y + toPt.y) * 0.5 - Math.abs(toPt.x - fromPt.x) * 0.12;
    const mt = 1 - moveT;
    const cx = (mt * mt * fromPt.x + 2 * mt * moveT * midX + moveT * moveT * toPt.x) * props.width;
    const cy =
      headerH + (mt * mt * fromPt.y + 2 * mt * moveT * midY + moveT * moveT * toPt.y) * bodyH;

    const rippleT = props.clickAtFrame !== undefined ? (frame - props.clickAtFrame) / 14 : -1;
    const showRipple = rippleT >= 0 && rippleT <= 1;

    cursorNode = createElement(
      "svg",
      {
        key: "cursor",
        width: props.width,
        height: props.height,
        style: { position: "absolute", inset: 0, pointerEvents: "none" },
      },
      showRipple
        ? createElement("circle", {
            cx,
            cy,
            r: 6 + 26 * easeOutCubic(rippleT),
            fill: "none",
            stroke: accent,
            strokeWidth: 2,
            strokeOpacity: 1 - clamp01(rippleT),
          })
        : null,
      createElement(
        "g",
        { transform: `translate(${cx.toFixed(2)}, ${cy.toFixed(2)})` },
        createElement("path", {
          d: "M 0 0 L 0 16 L 4.5 12.5 L 8.2 19 L 10.8 17.6 L 7.2 11.2 L 12.5 11.2 Z",
          fill: "#f8fafc",
          stroke: "#0f172a",
          strokeWidth: 1.4,
          strokeLinejoin: "round",
        }),
      ),
    );
  }

  return createElement(
    "div",
    {
      style: {
        position: "relative",
        width: props.width,
        height: props.height,
        boxSizing: "border-box",
        borderRadius: "12px",
        overflow: "hidden",
        border: "1px solid rgba(148, 163, 184, 0.24)",
        backgroundColor: props.background ?? "#0f172a",
        fontFamily: SANS_STACK,
        transform: `translateY(${((1 - enterP) * 14).toFixed(2)}px)`,
        opacity: 0.25 + 0.75 * enterP,
      },
    },
    createElement(
      "div",
      {
        key: "chrome-bar",
        style: {
          height: `${headerH}px`,
          display: "flex",
          alignItems: "center",
          gap: "8px",
          padding: "0 12px",
          backgroundColor: "#1e293b",
          borderBottom: "1px solid rgba(148, 163, 184, 0.16)",
        },
      },
      ...(chrome === "macos"
        ? ["#ef4444", "#f59e0b", "#10b981"].map((dotColor, di) =>
            createElement("span", {
              key: `dot-${di}`,
              style: {
                width: "9px",
                height: "9px",
                borderRadius: "999px",
                backgroundColor: dotColor,
                display: "inline-block",
              },
            }),
          )
        : []),
      createElement(
        "span",
        {
          style: {
            marginLeft: chrome === "macos" ? "6px" : "0",
            fontSize: "12px",
            fontWeight: 600,
            color: "#e2e8f0",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          },
        },
        props.title,
      ),
    ),
    createElement(
      "div",
      { key: "body", style: { width: props.width, height: bodyH, position: "relative" } },
      bodyContent,
    ),
    spotlightNode,
    cursorNode,
  );
}

/* ------------------------------------------- VCG-11: vcg.paper.illustrated */

function deterministicHash32(seed: number, index: number, salt: number): number {
  let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(index | 0, 0x85ebca6b) ^ (salt | 0)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function hashUnit01(seed: number, index: number, salt: number): number {
  return (deterministicHash32(seed, index, salt) >>> 8) / 16_777_216;
}

function hashString32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function renderVcgPaperIllustrated(
  props: VcgPaperIllustratedProps,
  frame: number,
  fps: number,
  seed: number,
): ReactNode {
  const safeFps = Math.max(1, fps);
  const paperStyle = props.paperStyle ?? "watercolor";
  const paperColor = props.paperColor ?? "#f5efe6";
  const inkColor = props.inkColor ?? "#1e293b";
  const accentInk = props.accentInkColor ?? "#c2410c";
  const grainScale = props.grainScale ?? 1;
  const inkBleed = props.inkBleed ?? 0.35;
  const misregister = props.misregisterPx ?? 3;
  const boilFps = props.boilFps ?? 0;

  // Blueprint 08 §2 VCG-11: `boilFps === 0` yields strictly static seed-locked texture
  // (zero temporal flicker); `boilFps > 0` steps at quantized frame-boil ticks.
  const boilStep = boilFps <= 0 ? 0 : Math.floor((frame / safeFps) * boilFps);
  const activeSeed = ((seed | 0) * 131 + boilStep * 7919) | 0;

  const w = props.width;
  const h = props.height;
  const paramSig = hashString32(
    `${paperStyle}|${grainScale.toFixed(4)}|${inkBleed.toFixed(4)}|${paperColor}|${inkColor}|${accentInk}|${misregister.toFixed(2)}`,
  ).toString(36);
  const filterPrefix = `vcg-paper-${Math.abs(activeSeed)}-${paramSig}-${w}x${h}`;
  const baseFreq = (0.045 / Math.max(0.2, grainScale)).toFixed(4);
  const dispScale = (inkBleed * (paperStyle === "woodcut" ? 10 : 18)).toFixed(2);

  const fiberLines: ReactNode[] = [];
  const fiberCount = 28;
  for (let i = 0; i < fiberCount; i += 1) {
    const fx = hashUnit01(seed, i, 11) * w;
    const fy = hashUnit01(seed, i, 23) * h;
    const len = (18 + hashUnit01(seed, i, 37) * 56) * grainScale;
    const angle = hashUnit01(seed, i, 53) * Math.PI * 2;
    const jitter = boilFps <= 0 ? 0 : (hashUnit01(activeSeed, i, 71) - 0.5) * 3.5;
    fiberLines.push(
      createElement("line", {
        key: `fiber-${i}`,
        x1: (fx + jitter).toFixed(2),
        y1: (fy - jitter).toFixed(2),
        x2: (fx + Math.cos(angle) * len + jitter).toFixed(2),
        y2: (fy + Math.sin(angle) * len - jitter).toFixed(2),
        stroke: inkColor,
        strokeOpacity: paperStyle === "risograph" ? 0.12 : 0.08,
        strokeWidth: (0.8 + hashUnit01(seed, i, 89) * 1.2).toFixed(2),
        strokeLinecap: "round",
      }),
    );
  }

  const boilJitterX = boilFps <= 0 ? 0 : (hashUnit01(activeSeed, 1, 101) - 0.5) * 4.2;
  const boilJitterY = boilFps <= 0 ? 0 : (hashUnit01(activeSeed, 2, 103) - 0.5) * 4.2;
  const misX = misregister + boilJitterX;
  const misY = misregister * 0.65 + boilJitterY;

  const cx = w * 0.5;
  const cy = h * 0.52;
  const rx = w * 0.34;
  const ry = h * 0.28;

  return createElement(
    "svg",
    {
      width: w,
      height: h,
      viewBox: `0 0 ${w} ${h}`,
      "data-vcg-operator": "vcg.paper.illustrated",
      "data-paper-style": paperStyle,
      "data-boil-step": String(boilStep),
      style: { display: "block" },
    },
    createElement(
      "defs",
      { key: "defs" },
      createElement(
        "filter",
        { id: `${filterPrefix}-bleed`, x: "-10%", y: "-10%", width: "120%", height: "120%" },
        createElement("feTurbulence", {
          type: "fractalNoise",
          baseFrequency: baseFreq,
          numOctaves: 3,
          seed: Math.abs(activeSeed) % 9973,
          result: "noise",
        }),
        createElement("feDisplacementMap", {
          in: "SourceGraphic",
          in2: "noise",
          scale: dispScale,
          xChannelSelector: "R",
          yChannelSelector: "G",
        }),
      ),
    ),
    createElement("rect", {
      key: "sheet",
      x: 0,
      y: 0,
      width: w,
      height: h,
      fill: props.background === "transparent" ? "none" : (props.background ?? paperColor),
    }),
    // Warm deckled inner paper frame
    createElement("rect", {
      key: "deckle",
      x: Math.round(w * 0.045),
      y: Math.round(h * 0.06),
      width: Math.round(w * 0.91),
      height: Math.round(h * 0.88),
      rx: paperStyle === "woodcut" ? 4 : 14,
      fill: paperColor,
      fillOpacity: props.background === "transparent" ? 0.92 : 1,
      stroke: inkColor,
      strokeOpacity: 0.22,
      strokeWidth: paperStyle === "woodcut" ? 3 : 1.5,
      filter: `url(#${filterPrefix}-bleed)`,
    }),
    // Misregistered secondary ink plate (risograph / woodcut registration offset)
    createElement("ellipse", {
      key: "ink-plate-accent",
      cx: (cx + misX).toFixed(2),
      cy: (cy + misY).toFixed(2),
      rx: rx.toFixed(2),
      ry: ry.toFixed(2),
      fill: accentInk,
      fillOpacity: paperStyle === "watercolor" ? 0.26 : 0.42,
      filter: `url(#${filterPrefix}-bleed)`,
    }),
    // Primary botanical / horizon ink wash motif
    createElement("path", {
      key: "ink-motif",
      d:
        `M ${(w * 0.14).toFixed(1)} ${(h * 0.68).toFixed(1)} ` +
        `Q ${(w * 0.36 + boilJitterX * 2).toFixed(1)} ${(h * 0.42 + boilJitterY * 2).toFixed(1)} ${(w * 0.56).toFixed(1)} ${(h * 0.62).toFixed(1)} ` +
        `T ${(w * 0.86).toFixed(1)} ${(h * 0.56).toFixed(1)} ` +
        `L ${(w * 0.86).toFixed(1)} ${(h * 0.82).toFixed(1)} ` +
        `L ${(w * 0.14).toFixed(1)} ${(h * 0.82).toFixed(1)} Z`,
      fill: inkColor,
      fillOpacity: paperStyle === "woodcut" ? 0.82 : 0.24,
      stroke: inkColor,
      strokeWidth: paperStyle === "woodcut" ? 3.2 : 1.6,
      strokeOpacity: 0.65,
      filter: `url(#${filterPrefix}-bleed)`,
    }),
    ...fiberLines,
  );
}

/* ----------------------------------------- VCG-13: vcg.particle.analytic2d */

export function renderVcgParticleAnalytic2d(
  props: VcgParticleAnalytic2dProps,
  frame: number,
  fps: number,
  seed: number,
): ReactNode {
  const safeFps = Math.max(1, fps);
  const t = frame / safeFps;
  const preset = props.preset ?? "dust";
  const count = Math.max(4, Math.min(256, Math.round(props.count ?? 36)));
  const speed = props.speed ?? 1;
  const drift = props.drift ?? 0.4;
  const baseSize = props.sizePx ?? 6;
  const primary = props.primaryColor ?? "#fde68a";
  const secondary = props.secondaryColor ?? "#38bdf8";
  const w = props.width;
  const h = props.height;

  // Closed-form analytic particle positions `P_i(t) = f(i, seed, t)` — zero cross-frame state!
  const nodes: ReactNode[] = [];
  for (let i = 0; i < count; i += 1) {
    const u0 = hashUnit01(seed, i, 211);
    const v0 = hashUnit01(seed, i, 223);
    const phase = hashUnit01(seed, i, 227) * Math.PI * 2;
    const rate = (0.35 + hashUnit01(seed, i, 229) * 0.9) * speed;
    const sizeScale = 0.55 + hashUnit01(seed, i, 233) * 0.95;
    const useSecondary = hashUnit01(seed, i, 239) > 0.55;
    const color = useSecondary ? secondary : primary;

    let nx: number;
    let ny: number;
    let alpha: number;
    if (preset === "sparks") {
      const life = (((t * rate * 0.65 + u0) % 1) + 1) % 1;
      nx = u0 + Math.sin(life * 6.283 + phase) * 0.08 * drift + (v0 - 0.5) * life * 0.35 * drift;
      ny = 1.04 - life * 0.96 + 0.12 * life * life;
      alpha = Math.sin(Math.min(1, life) * Math.PI) * 0.92;
    } else if (preset === "bubbles") {
      const life = (((t * rate * 0.32 + v0) % 1) + 1) % 1;
      nx = u0 + Math.sin(t * 2.1 * speed + phase) * 0.045 * drift;
      ny = 1.05 - life * 1.1;
      alpha = (0.3 + 0.55 * Math.sin(life * Math.PI)) * 0.85;
    } else if (preset === "fireflies") {
      nx = u0 + Math.sin(t * 0.85 * rate + phase) * 0.11 * drift;
      ny = v0 + Math.cos(t * 0.68 * rate + phase * 1.3) * 0.09 * drift;
      const pulse = 0.5 + 0.5 * Math.sin(t * 3.4 * Math.max(0.25, speed) + phase);
      alpha = 0.18 + 0.78 * pulse * pulse;
    } else {
      // "dust" motes: gentle upward-diagonal convection + sinusoidal turbulence
      const advX = (((u0 + t * 0.055 * rate * drift) % 1) + 1) % 1;
      const advY = (((v0 - t * 0.045 * rate) % 1) + 1) % 1;
      nx = advX + Math.sin(t * 1.3 + phase) * 0.025 * drift;
      ny = advY + Math.cos(t * 1.1 + phase) * 0.02 * drift;
      alpha = 0.32 + 0.48 * (0.5 + 0.5 * Math.sin(t * 1.8 + phase));
    }

    const px = (((nx % 1) + 1) % 1) * w;
    const py = (((ny % 1) + 1) % 1) * h;
    const r = Math.max(1, baseSize * sizeScale * 0.5);

    if (preset === "bubbles") {
      nodes.push(
        createElement("circle", {
          key: `pt-${i}`,
          cx: px.toFixed(2),
          cy: py.toFixed(2),
          r: r.toFixed(2),
          fill: color,
          fillOpacity: (alpha * 0.22).toFixed(3),
          stroke: color,
          strokeOpacity: alpha.toFixed(3),
          strokeWidth: Math.max(1, r * 0.28).toFixed(2),
        }),
      );
    } else if (preset === "sparks") {
      const tailDx = -Math.sin(phase) * r * 2.2;
      const tailDy = r * 3.1;
      nodes.push(
        createElement("line", {
          key: `pt-${i}`,
          x1: px.toFixed(2),
          y1: py.toFixed(2),
          x2: (px + tailDx).toFixed(2),
          y2: (py + tailDy).toFixed(2),
          stroke: color,
          strokeOpacity: alpha.toFixed(3),
          strokeWidth: Math.max(1.2, r * 0.75).toFixed(2),
          strokeLinecap: "round",
        }),
      );
    } else {
      nodes.push(
        createElement(
          "g",
          { key: `pt-${i}` },
          preset === "fireflies"
            ? createElement("circle", {
                cx: px.toFixed(2),
                cy: py.toFixed(2),
                r: (r * 2.3).toFixed(2),
                fill: color,
                fillOpacity: (alpha * 0.24).toFixed(3),
              })
            : null,
          createElement("circle", {
            cx: px.toFixed(2),
            cy: py.toFixed(2),
            r: r.toFixed(2),
            fill: color,
            fillOpacity: alpha.toFixed(3),
          }),
        ),
      );
    }
  }

  return createElement(
    "svg",
    {
      width: w,
      height: h,
      viewBox: `0 0 ${w} ${h}`,
      "data-vcg-operator": "vcg.particle.analytic2d",
      "data-particle-preset": preset,
      style: { display: "block" },
    },
    props.background !== undefined && props.background !== "transparent"
      ? createElement("rect", {
          key: "bg",
          x: 0,
          y: 0,
          width: w,
          height: h,
          fill: props.background,
        })
      : null,
    ...nodes,
  );
}
