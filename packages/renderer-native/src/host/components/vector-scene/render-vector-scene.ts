// Universal Pure-Data Vector Animation Renderer (`vcg.vector.scene`).
//
// Browser-pure React SVG renderer consuming `@motion/core/vector-scene`.
// Zero `eval`, zero `dangerouslySetInnerHTML`, zero network requests,
// deterministic random-seek output across frames.
//
// M4-01: renders instance-namespaced `<defs>` (gradients, clipPath, mask and
// reusable nodes), `<use>`, `<line>`, static transforms composed with the
// dynamic `animate` transform, fill-rule, stroke dash arrays/offsets (static or
// animated), stroke-linejoin, pathLength, and transparent backgrounds without
// any cross-instance SVG id collision.

import type { VcgVectorSceneProps } from "@motion/core/frame-component";
import {
  deriveVectorSceneNamespace,
  evaluateNodeTransform,
  VECTOR_SCENE_ID_NAMESPACE_PREFIX,
  type VectorDef,
  type VectorGradientStop,
  type VectorSceneNode,
} from "@motion/core/vector-scene";
import { createElement, type ReactNode } from "react";

/* --------------------------------------------------------- id namespacing */

function defDomId(namespace: string, id: string): string {
  return `${namespace}--def--${id}`;
}

function nodeDomId(namespace: string, id: string): string {
  return `${namespace}--${id}`;
}

const LOCAL_REF_RE = /^(?:url\(\s*#([A-Za-z0-9_.:-]+)\s*\)|#([A-Za-z0-9_.:-]+))$/;

function localRefId(value: string): string | undefined {
  const match = LOCAL_REF_RE.exec(value.trim());
  if (match === null) return undefined;
  return match[1] ?? match[2];
}

/** Namespace `url(#id)` paint references; leave plain colors (including hex) untouched. */
export function namespacedPaint(value: string | undefined, namespace: string): string | undefined {
  if (value === undefined) return undefined;
  // Only `url(#id)` is a paint-server reference; a bare `#rrggbb` is a color.
  if (!/^url\(/i.test(value.trim())) return value;
  const id = localRefId(value);
  // A `url(...)` paint that is not a local `#id` reference (e.g. an external
  // `url(https://...)`) has no in-document target: drop it (undefined) rather
  // than emit a raw external reference the renderer must never fetch.
  return id === undefined ? undefined : `url(#${defDomId(namespace, id)})`;
}

function namespacedUrlRef(value: string | undefined, namespace: string): string | undefined {
  if (value === undefined) return undefined;
  const id = localRefId(value);
  return id === undefined ? undefined : `url(#${defDomId(namespace, id)})`;
}

/* ------------------------------------------------------------- transforms */

function buildDynamicTransform(
  node: VectorSceneNode,
  frame: number,
): {
  readonly transform?: string;
  readonly opacity: number;
  readonly strokeDashoffset?: number;
} {
  const tf = evaluateNodeTransform(node, frame);
  const parts: string[] = [];
  if (tf.tx !== 0 || tf.ty !== 0) {
    parts.push(`translate(${tf.tx} ${tf.ty})`);
  }
  const hasPivot = tf.pivotX !== 0 || tf.pivotY !== 0;
  if (tf.rotateDeg !== 0) {
    if (hasPivot) {
      parts.push(`rotate(${tf.rotateDeg} ${tf.pivotX} ${tf.pivotY})`);
    } else {
      parts.push(`rotate(${tf.rotateDeg})`);
    }
  }
  if (tf.scaleX !== 1 || tf.scaleY !== 1) {
    if (hasPivot) {
      parts.push(
        `translate(${tf.pivotX} ${tf.pivotY}) scale(${tf.scaleX} ${tf.scaleY}) translate(${-tf.pivotX} ${-tf.pivotY})`,
      );
    } else {
      parts.push(`scale(${tf.scaleX} ${tf.scaleY})`);
    }
  }
  return {
    ...(parts.length > 0 ? { transform: parts.join(" ") } : {}),
    opacity: tf.opacity,
    ...(tf.strokeDashoffset !== undefined ? { strokeDashoffset: tf.strokeDashoffset } : {}),
  };
}

/* ---------------------------------------------------------------- defs */

function renderGradientStops(stops: readonly VectorGradientStop[]): ReactNode[] {
  return stops.map((stop, index) =>
    createElement("stop", {
      key: `stop-${index}`,
      offset: `${Math.round(stop.offset * 10000) / 100}%`,
      stopColor: stop.color,
      ...(stop.opacity !== undefined ? { stopOpacity: stop.opacity } : {}),
    }),
  );
}

function formatGradientCoordinate(value: number, units: VectorDef["units"]): string | number {
  if (units === "userSpaceOnUse") return value;
  return `${Math.round(value * 10000) / 100}%`;
}

function renderGradientDef(def: VectorDef, namespace: string): ReactNode {
  const units = def.units ?? "objectBoundingBox";
  const stops = renderGradientStops(def.stops ?? []);
  if (def.kind === "linearGradient") {
    return createElement(
      "linearGradient",
      {
        key: def.id,
        id: defDomId(namespace, def.id),
        gradientUnits: units,
        x1: formatGradientCoordinate(def.x1 ?? 0, units),
        y1: formatGradientCoordinate(def.y1 ?? 0, units),
        x2: formatGradientCoordinate(def.x2 ?? 1, units),
        y2: formatGradientCoordinate(def.y2 ?? 0, units),
      },
      ...stops,
    );
  }
  return createElement(
    "radialGradient",
    {
      key: def.id,
      id: defDomId(namespace, def.id),
      gradientUnits: units,
      cx: formatGradientCoordinate(def.cx ?? 0.5, units),
      cy: formatGradientCoordinate(def.cy ?? 0.5, units),
      r: formatGradientCoordinate(def.r ?? 0.5, units),
      ...(def.fx !== undefined ? { fx: formatGradientCoordinate(def.fx, units) } : {}),
      ...(def.fy !== undefined ? { fy: formatGradientCoordinate(def.fy, units) } : {}),
    },
    ...stops,
  );
}

function renderDef(
  def: VectorDef,
  frame: number,
  namespace: string,
  viewBoxWidth: number,
  viewBoxHeight: number,
): ReactNode {
  switch (def.kind) {
    case "linearGradient":
    case "radialGradient":
      return renderGradientDef(def, namespace);
    case "clipPath":
      return createElement(
        "clipPath",
        { key: def.id, id: defDomId(namespace, def.id), clipPathUnits: "userSpaceOnUse" },
        ...(def.children ?? []).map((child, index) =>
          renderNode(child, frame, `${def.id}-${index}`, namespace),
        ),
      );
    case "mask":
      return createElement(
        "mask",
        {
          key: def.id,
          id: defDomId(namespace, def.id),
          maskUnits: "userSpaceOnUse",
          maskContentUnits: "userSpaceOnUse",
          x: 0,
          y: 0,
          width: viewBoxWidth,
          height: viewBoxHeight,
        },
        ...(def.children ?? []).map((child, index) =>
          renderNode(child, frame, `${def.id}-${index}`, namespace),
        ),
      );
    case "node":
      return def.node === undefined
        ? null
        : renderNode(def.node, frame, def.id, namespace, defDomId(namespace, def.id));
    default:
      return null;
  }
}

/* --------------------------------------------------------------- nodes */

function renderNode(
  node: VectorSceneNode,
  frame: number,
  key: string,
  namespace: string,
  idOverride?: string,
): ReactNode {
  const {
    transform: dynamicTransform,
    opacity,
    strokeDashoffset,
  } = buildDynamicTransform(node, frame);
  const transformParts = [node.staticTransform, dynamicTransform].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  );
  const transform = transformParts.length > 0 ? transformParts.join(" ") : undefined;
  const fill = namespacedPaint(node.fill, namespace);
  const stroke = namespacedPaint(node.stroke, namespace);
  const clipPath = namespacedUrlRef(node.clipPath, namespace);
  const mask = namespacedUrlRef(node.mask, namespace);
  const dashOffset = strokeDashoffset ?? node.strokeDashoffset;

  const common: Record<string, unknown> = {
    key,
    // A04: node ids are instance-scoped so two scenes on one shot never share a
    // DOM id even when their authored node ids are identical.
    id: idOverride ?? nodeDomId(namespace, node.id),
    opacity,
    ...(transform !== undefined ? { transform } : {}),
    ...(fill !== undefined ? { fill } : {}),
    ...(stroke !== undefined ? { stroke } : {}),
    ...(node.strokeWidth !== undefined ? { strokeWidth: node.strokeWidth } : {}),
    ...(node.strokeLinecap !== undefined ? { strokeLinecap: node.strokeLinecap } : {}),
    ...(node.strokeLinejoin !== undefined ? { strokeLinejoin: node.strokeLinejoin } : {}),
    ...(node.strokeDasharray !== undefined ? { strokeDasharray: node.strokeDasharray } : {}),
    ...(dashOffset !== undefined ? { strokeDashoffset: dashOffset } : {}),
    ...(node.fillRule !== undefined ? { fillRule: node.fillRule } : {}),
    ...(node.pathLength !== undefined ? { pathLength: node.pathLength } : {}),
    ...(clipPath !== undefined ? { clipPath } : {}),
    ...(mask !== undefined ? { mask } : {}),
  };

  switch (node.kind) {
    case "group":
      return createElement(
        "g",
        common,
        ...(node.children ?? []).map((child, idx) =>
          renderNode(child, frame, `${key}-${idx}`, namespace),
        ),
      );
    case "rect":
      return createElement("rect", {
        ...common,
        x: node.x ?? 0,
        y: node.y ?? 0,
        width: node.width ?? 0,
        height: node.height ?? 0,
        ...(node.rx !== undefined ? { rx: node.rx } : {}),
        ...(node.ry !== undefined ? { ry: node.ry } : {}),
      });
    case "circle":
      return createElement("circle", {
        ...common,
        cx: node.cx ?? 0,
        cy: node.cy ?? 0,
        r: node.r ?? 0,
      });
    case "ellipse":
      return createElement("ellipse", {
        ...common,
        cx: node.cx ?? 0,
        cy: node.cy ?? 0,
        rx: node.rx ?? 0,
        ry: node.ry ?? 0,
      });
    case "path":
      return createElement("path", {
        ...common,
        d: node.d ?? "",
      });
    case "polygon":
      return createElement("polygon", {
        ...common,
        points: node.points ?? "",
      });
    case "line":
      return createElement("line", {
        ...common,
        x1: node.x1 ?? 0,
        y1: node.y1 ?? 0,
        x2: node.x2 ?? 0,
        y2: node.y2 ?? 0,
      });
    case "use": {
      const href = node.href === undefined ? undefined : localRefId(node.href);
      return createElement("use", {
        ...common,
        ...(href !== undefined ? { href: `#${defDomId(namespace, href)}` } : {}),
        ...(node.x !== undefined ? { x: node.x } : {}),
        ...(node.y !== undefined ? { y: node.y } : {}),
      });
    }
    case "text":
      return createElement(
        "text",
        {
          ...common,
          x: node.x ?? 0,
          y: node.y ?? 0,
          fontSize: node.fontSize ?? 28,
          fontWeight: node.fontWeight ?? 600,
          textAnchor: node.textAnchor ?? "start",
          fontFamily: "Inter, system-ui, -apple-system, sans-serif",
        },
        node.text ?? "",
      );
  }
}

/* ------------------------------------------------------------- entry */

export function renderVcgVectorScene(props: VcgVectorSceneProps, frame: number): ReactNode {
  const effectiveFrame = frame * (props.speed ?? 1);
  const { scene } = props;
  const vbW = scene.viewBoxWidth;
  const vbH = scene.viewBoxHeight;
  const bgTop = scene.background ?? props.background;
  const bgBottom = scene.backgroundBottom ?? bgTop;
  const hasBackground = bgTop !== undefined && bgTop !== "transparent" && bgTop !== "none";
  // A04: scope every internal SVG id by a stable per-instance namespace. The host
  // injects the invocation's `instanceId` as `instanceKey`; direct callers fall
  // back to a deterministic scene/position key (never a random one).
  const namespace = deriveVectorSceneNamespace({
    ...(props.instanceKey !== undefined ? { instanceKey: props.instanceKey } : {}),
    scene,
    ...(props.x !== undefined ? { x: props.x } : {}),
    ...(props.y !== undefined ? { y: props.y } : {}),
    ...(props.zIndex !== undefined ? { zIndex: props.zIndex } : {}),
  });
  const backgroundGradientId = `${VECTOR_SCENE_ID_NAMESPACE_PREFIX}-${namespace}`;

  const defsChildren: ReactNode[] = [];
  if (hasBackground) {
    defsChildren.push(
      createElement(
        "linearGradient",
        {
          key: "background-gradient",
          id: backgroundGradientId,
          x1: "0",
          y1: "0",
          x2: "0",
          y2: "1",
        },
        createElement("stop", { key: "bg-top", offset: "0%", stopColor: bgTop }),
        createElement("stop", {
          key: "bg-bottom",
          offset: "100%",
          stopColor: bgBottom ?? bgTop,
        }),
      ),
    );
  }
  for (const def of scene.defs ?? []) {
    defsChildren.push(renderDef(def, effectiveFrame, namespace, vbW, vbH));
  }

  return createElement(
    "svg",
    {
      width: props.width,
      height: props.height,
      viewBox: `0 0 ${vbW} ${vbH}`,
      preserveAspectRatio: "xMidYMid slice",
      style: { display: "block" },
      "data-vcg-operator": "vcg.vector.scene",
      "data-vcg-instance": namespace,
    },
    defsChildren.length > 0 ? createElement("defs", { key: "scene-defs" }, ...defsChildren) : null,
    hasBackground
      ? createElement("rect", {
          key: "background",
          x: 0,
          y: 0,
          width: vbW,
          height: vbH,
          fill: `url(#${backgroundGradientId})`,
        })
      : null,
    ...scene.nodes.map((node, idx) => renderNode(node, effectiveFrame, `n-${idx}`, namespace)),
    props.title !== undefined && props.title.length > 0
      ? createElement(
          "g",
          { key: "title-overlay" },
          createElement("rect", {
            x: vbW * 0.05,
            y: vbH * 0.8,
            width: vbW * 0.9,
            height: vbH * 0.14,
            rx: 18,
            fill: "rgba(9, 13, 24, 0.72)",
            stroke: "rgba(255, 255, 255, 0.16)",
            strokeWidth: 1.5,
          }),
          createElement(
            "text",
            {
              x: vbW * 0.5,
              y: vbH * (props.subtitle ? 0.858 : 0.882),
              fill: "#f8fafc",
              fontSize: Math.round(vbH * 0.042),
              fontWeight: 700,
              textAnchor: "middle",
              fontFamily: "Inter, system-ui, -apple-system, sans-serif",
            },
            props.title,
          ),
          props.subtitle !== undefined && props.subtitle.length > 0
            ? createElement(
                "text",
                {
                  x: vbW * 0.5,
                  y: vbH * 0.908,
                  fill: "#cbd5e1",
                  fontSize: Math.round(vbH * 0.026),
                  fontWeight: 500,
                  textAnchor: "middle",
                  fontFamily: "Inter, system-ui, -apple-system, sans-serif",
                },
                props.subtitle,
              )
            : null,
        )
      : null,
  );
}
