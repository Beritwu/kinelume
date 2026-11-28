// Universal Pure-Data Vector Animation Socket (`vcg.vector.scene`).
//
// Browser-pure, zero-I/O, zero-eval contract for importing and rendering
// sanitized Fable 5.2 / SVG / Lottie-style vector scenes & storybook art
// inside the single Remotion composition host (I-1 / I-2 compliant).
//
// M4-01 hardens the socket into a STRICT CLOSED SCHEMA: every object level
// rejects unknown keys with an exact JSON path (so an unexecuted field such as
// `waves` can never be silently accepted), and the animation semantics now
// cover the deterministic subset an asset compiler can emit losslessly
// (`defs`, `use`, `line`, static transforms, `cubic-bezier`, discrete steps,
// loop/delay/direction, animated stroke-dashoffset).

export const VECTOR_SCENE_COMPONENT_ID = "vcg.vector.scene" as const;
export const VECTOR_SCENE_MAX_NODES = 256;
export const VECTOR_SCENE_MAX_DEPTH = 8;
export const VECTOR_SCENE_MAX_KEYFRAMES = 32;

export const VECTOR_NODE_KINDS = [
  "group",
  "rect",
  "circle",
  "ellipse",
  "path",
  "polygon",
  "text",
  "line",
  "use",
] as const;
export type VectorNodeKind = (typeof VECTOR_NODE_KINDS)[number];

/** Normalized cubic-bezier control points `(x1, y1, x2, y2)`. */
export type VectorCubicBezier = readonly [number, number, number, number];

/**
 * Deterministic easing subset. `cubicBezier` mirrors CSS
 * `cubic-bezier(x1,y1,x2,y2)`; `step-start` / `step-end` mirror the CSS
 * discrete timing functions.
 */
export type VectorEaseKind =
  | "linear"
  | "easeInOut"
  | "easeOut"
  | "spring"
  | "step-start"
  | "step-end"
  | { readonly cubicBezier: VectorCubicBezier };

export const VECTOR_ANIMATION_DIRECTIONS = [
  "normal",
  "reverse",
  "alternate",
  "alternate-reverse",
] as const;
export type VectorAnimationDirection = (typeof VECTOR_ANIMATION_DIRECTIONS)[number];

export interface VectorKeyframe {
  readonly frame: number;
  readonly value: number;
  readonly ease?: VectorEaseKind;
}

export interface VectorWaveTrack {
  readonly wave: "sin" | "cos";
  readonly amp: number;
  readonly periodFrames: number;
  readonly phase?: number;
  readonly base?: number;
}

export type VectorAnimTrack = number | readonly VectorKeyframe[] | VectorWaveTrack;

export interface VectorNodeAnimation {
  readonly tx?: VectorAnimTrack;
  readonly ty?: VectorAnimTrack;
  readonly scale?: VectorAnimTrack;
  readonly scaleX?: VectorAnimTrack;
  readonly scaleY?: VectorAnimTrack;
  readonly rotateDeg?: VectorAnimTrack;
  readonly opacity?: VectorAnimTrack;
  readonly strokeDashoffset?: VectorAnimTrack;
  readonly pivotX?: number;
  readonly pivotY?: number;
  /** Loop period in frames (CSS `animation-duration` at the compile fps). */
  readonly loopFrames?: number;
  /** Frames to hold before the animation starts (CSS `animation-delay`). */
  readonly delayFrames?: number;
  /** CSS `animation-direction`. */
  readonly direction?: VectorAnimationDirection;
}

export const VECTOR_GRADIENT_UNITS = ["objectBoundingBox", "userSpaceOnUse"] as const;
export type VectorGradientUnits = (typeof VECTOR_GRADIENT_UNITS)[number];

export interface VectorGradientStop {
  /** 0..1 fraction along the gradient vector. */
  readonly offset: number;
  readonly color: string;
  readonly opacity?: number;
}

export const VECTOR_DEF_KINDS = [
  "linearGradient",
  "radialGradient",
  "clipPath",
  "mask",
  "node",
] as const;
export type VectorDefKind = (typeof VECTOR_DEF_KINDS)[number];

/**
 * A reusable `<defs>` entry. Gradients carry stops; `clipPath`/`mask` carry a
 * node subtree; `node` carries one reusable `VectorSceneNode` (referenced by
 * `kind: "use"`).
 */
export interface VectorDef {
  readonly id: string;
  readonly kind: VectorDefKind;
  readonly units?: VectorGradientUnits;
  readonly x1?: number;
  readonly y1?: number;
  readonly x2?: number;
  readonly y2?: number;
  readonly cx?: number;
  readonly cy?: number;
  readonly r?: number;
  readonly fx?: number;
  readonly fy?: number;
  readonly stops?: readonly VectorGradientStop[];
  readonly children?: readonly VectorSceneNode[];
  readonly node?: VectorSceneNode;
}

export interface VectorSceneNode {
  readonly id: string;
  readonly kind: VectorNodeKind;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly rx?: number;
  readonly ry?: number;
  readonly cx?: number;
  readonly cy?: number;
  readonly r?: number;
  readonly d?: string;
  readonly points?: string;
  readonly text?: string;
  readonly fontSize?: number;
  readonly fontWeight?: number;
  readonly textAnchor?: "start" | "middle" | "end";
  readonly fill?: string;
  readonly stroke?: string;
  readonly strokeWidth?: number;
  readonly strokeLinecap?: "butt" | "round" | "square";
  readonly strokeLinejoin?: "miter" | "round" | "bevel";
  readonly strokeDasharray?: string;
  readonly strokeDashoffset?: number;
  readonly fillRule?: "nonzero" | "evenodd";
  readonly pathLength?: number;
  readonly clipPath?: string;
  readonly mask?: string;
  /** `<line>` endpoints. */
  readonly x1?: number;
  readonly y1?: number;
  readonly x2?: number;
  readonly y2?: number;
  /** `<use>` target: a local `#defId` reference. */
  readonly href?: string;
  /**
   * Static SVG `transform` string, composed BEFORE the dynamic `animate`
   * transform so authored placement is never conflated with animation.
   */
  readonly staticTransform?: string;
  readonly opacity?: number;
  readonly animate?: VectorNodeAnimation;
  readonly children?: readonly VectorSceneNode[];
}

export interface VectorSceneData {
  readonly viewBoxWidth: number;
  readonly viewBoxHeight: number;
  readonly background?: string;
  readonly backgroundBottom?: string;
  readonly defs?: readonly VectorDef[];
  readonly nodes: readonly VectorSceneNode[];
}

export interface EvaluatedVectorTransform {
  readonly tx: number;
  readonly ty: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly rotateDeg: number;
  readonly opacity: number;
  readonly pivotX: number;
  readonly pivotY: number;
  /** Present only when a node animates `strokeDashoffset`. */
  readonly strokeDashoffset?: number;
}

export interface VectorSceneValidationIssue {
  readonly path: string;
  readonly message: string;
}

export interface VectorSceneValidationResult {
  readonly valid: boolean;
  readonly issues: readonly VectorSceneValidationIssue[];
}

/* ------------------------------------------------------- closed key tables */

const SCENE_KEYS: ReadonlySet<string> = new Set([
  "viewBoxWidth",
  "viewBoxHeight",
  "background",
  "backgroundBottom",
  "defs",
  "nodes",
]);

const NODE_KEYS: ReadonlySet<string> = new Set([
  "id",
  "kind",
  "x",
  "y",
  "width",
  "height",
  "rx",
  "ry",
  "cx",
  "cy",
  "r",
  "d",
  "points",
  "text",
  "fontSize",
  "fontWeight",
  "textAnchor",
  "fill",
  "stroke",
  "strokeWidth",
  "strokeLinecap",
  "strokeLinejoin",
  "strokeDasharray",
  "strokeDashoffset",
  "fillRule",
  "pathLength",
  "clipPath",
  "mask",
  "x1",
  "y1",
  "x2",
  "y2",
  "href",
  "staticTransform",
  "opacity",
  "animate",
  "children",
]);

const ANIMATION_KEYS: ReadonlySet<string> = new Set([
  "tx",
  "ty",
  "scale",
  "scaleX",
  "scaleY",
  "rotateDeg",
  "opacity",
  "strokeDashoffset",
  "pivotX",
  "pivotY",
  "loopFrames",
  "delayFrames",
  "direction",
]);

const KEYFRAME_KEYS: ReadonlySet<string> = new Set(["frame", "value", "ease"]);
const WAVE_KEYS: ReadonlySet<string> = new Set(["wave", "amp", "periodFrames", "phase", "base"]);
const EASE_KEYS: ReadonlySet<string> = new Set(["cubicBezier"]);

const DEF_KEYS: ReadonlySet<string> = new Set([
  "id",
  "kind",
  "units",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "fx",
  "fy",
  "stops",
  "children",
  "node",
]);

const GRADIENT_STOP_KEYS: ReadonlySet<string> = new Set(["offset", "color", "opacity"]);

const EASE_KINDS: ReadonlySet<string> = new Set([
  "linear",
  "easeInOut",
  "easeOut",
  "spring",
  "step-start",
  "step-end",
]);

/* --------------------------------------------------------------- primitives */

const SAFE_COLOR_RE =
  /^(?:none|transparent|currentColor|#[0-9a-f]{3}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/i;
const SAFE_PAINT_RE =
  /^(?:none|transparent|currentColor|#[0-9a-f]{3}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|url\(\s*#[A-Za-z0-9_.:-]+\s*\))$/i;
const SAFE_LOCAL_REF_RE = /^#([A-Za-z0-9_.:-]+)$/;
const SAFE_URL_REF_RE = /^url\(\s*#([A-Za-z0-9_.:-]+)\s*\)$/;
const SAFE_PATH_D_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+-]+$/;
const SAFE_POINTS_RE = /^[0-9.,\s+-]+$/;
const SAFE_DASH_RE = /^(?:none|[0-9]*\.?[0-9]+(?:px)?(?:[,\s]+[0-9]*\.?[0-9]+(?:px)?)*)$/;
const SAFE_TRANSFORM_RE =
  /^(?:\s*(?:matrix|translate|translateX|translateY|scale|scaleX|scaleY|rotate|skewX|skewY)\(\s*[-+0-9.eE,\s]+\)\s*)+$/;
const SAFE_HREF_RE = /^#([A-Za-z0-9_.:-]+)$/;
const UNSAFE_TEXT_RE = /<script|javascript:|vbscript:|data:|https?:\/\/|on[a-z]+\s*=/i;

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function rejectUnknownKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  typeName: string,
  path: string,
  issues: VectorSceneValidationIssue[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      issues.push({
        path: `${path}.${key}`,
        message: `unknown key ${JSON.stringify(key)} is not part of ${typeName}`,
      });
    }
  }
}

function validateColor(value: unknown, path: string, issues: VectorSceneValidationIssue[]): void {
  if (value === undefined) return;
  if (typeof value !== "string" || !SAFE_COLOR_RE.test(value.trim())) {
    issues.push({
      path,
      message: `invalid or unsafe color value ${JSON.stringify(value)}`,
    });
  }
}

function validatePaint(value: unknown, path: string, issues: VectorSceneValidationIssue[]): void {
  if (value === undefined) return;
  if (typeof value !== "string" || !SAFE_PAINT_RE.test(value.trim())) {
    issues.push({
      path,
      message: `invalid or unsafe paint value ${JSON.stringify(value)} (local url(#id) or color only)`,
    });
  }
}

function validateLocalUrlRef(
  value: unknown,
  path: string,
  issues: VectorSceneValidationIssue[],
): void {
  if (value === undefined) return;
  if (typeof value !== "string") {
    issues.push({ path, message: "reference must be a local #id string" });
    return;
  }
  const trimmed = value.trim();
  const match = SAFE_URL_REF_RE.exec(trimmed) ?? SAFE_LOCAL_REF_RE.exec(trimmed);
  if (match === null) {
    issues.push({
      path,
      message: `reference must be a local #id or url(#id), got ${JSON.stringify(value)}`,
    });
  }
}

function validateEase(ease: unknown, path: string, issues: VectorSceneValidationIssue[]): void {
  if (ease === undefined) return;
  if (typeof ease === "string") {
    if (!EASE_KINDS.has(ease)) {
      issues.push({ path, message: `unsupported ease ${JSON.stringify(ease)}` });
    }
    return;
  }
  if (!isPlainRecord(ease)) {
    issues.push({ path, message: "ease must be a keyword or { cubicBezier: [x1,y1,x2,y2] }" });
    return;
  }
  rejectUnknownKeys(ease, EASE_KEYS, "VectorEase", path, issues);
  const control = ease["cubicBezier"];
  if (
    !Array.isArray(control) ||
    control.length !== 4 ||
    !control.every((entry) => isFiniteNum(entry))
  ) {
    issues.push({ path, message: "cubicBezier must be exactly four finite numbers" });
    return;
  }
  const x1 = control[0] as number;
  const x2 = control[2] as number;
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) {
    issues.push({ path, message: "cubicBezier x1/x2 must be within [0, 1]" });
  }
}

function validateTrack(value: unknown, path: string, issues: VectorSceneValidationIssue[]): void {
  if (value === undefined) return;
  if (isFiniteNum(value)) return;
  if (Array.isArray(value)) {
    if (value.length === 0 || value.length > VECTOR_SCENE_MAX_KEYFRAMES) {
      issues.push({
        path,
        message: `keyframe array must have 1..${VECTOR_SCENE_MAX_KEYFRAMES} entries`,
      });
      return;
    }
    for (let i = 0; i < value.length; i += 1) {
      const keyframePath = `${path}[${i}]`;
      const keyframe = value[i];
      if (!isPlainRecord(keyframe)) {
        issues.push({ path: keyframePath, message: "keyframe must be an object" });
        continue;
      }
      rejectUnknownKeys(keyframe, KEYFRAME_KEYS, "VectorKeyframe", keyframePath, issues);
      if (!isFiniteNum(keyframe["frame"]) || !isFiniteNum(keyframe["value"])) {
        issues.push({
          path: keyframePath,
          message: "keyframe must have finite numeric frame and value",
        });
      }
      validateEase(keyframe["ease"], `${keyframePath}.ease`, issues);
    }
    return;
  }
  if (isPlainRecord(value)) {
    rejectUnknownKeys(value, WAVE_KEYS, "VectorWaveTrack", path, issues);
    const wave = value["wave"];
    if (
      (wave !== "sin" && wave !== "cos") ||
      !isFiniteNum(value["amp"]) ||
      !isFiniteNum(value["periodFrames"]) ||
      (value["periodFrames"] as number) <= 0
    ) {
      issues.push({
        path,
        message: 'wave track requires wave ("sin"|"cos"), finite amp, and periodFrames > 0',
      });
    }
    if (value["phase"] !== undefined && !isFiniteNum(value["phase"])) {
      issues.push({ path: `${path}.phase`, message: "phase must be a finite number" });
    }
    if (value["base"] !== undefined && !isFiniteNum(value["base"])) {
      issues.push({ path: `${path}.base`, message: "base must be a finite number" });
    }
    return;
  }
  issues.push({ path, message: "invalid animation track value" });
}

/* ------------------------------------------------------------- node checks */

function validateStringAnchor(
  value: unknown,
  allowed: readonly string[],
  path: string,
  issues: VectorSceneValidationIssue[],
): void {
  if (value === undefined) return;
  if (typeof value !== "string" || !allowed.includes(value)) {
    issues.push({
      path,
      message: `must be one of ${allowed.map((entry) => JSON.stringify(entry)).join(", ")}`,
    });
  }
}

function validateNodeAnimation(
  animate: unknown,
  path: string,
  issues: VectorSceneValidationIssue[],
): void {
  if (animate === undefined) return;
  if (!isPlainRecord(animate)) {
    issues.push({ path, message: "animate must be an object" });
    return;
  }
  rejectUnknownKeys(animate, ANIMATION_KEYS, "VectorNodeAnimation", path, issues);
  for (const key of [
    "tx",
    "ty",
    "scale",
    "scaleX",
    "scaleY",
    "rotateDeg",
    "opacity",
    "strokeDashoffset",
  ]) {
    validateTrack(animate[key], `${path}.${key}`, issues);
  }
  for (const key of ["pivotX", "pivotY"]) {
    if (animate[key] !== undefined && !isFiniteNum(animate[key])) {
      issues.push({ path: `${path}.${key}`, message: `${key} must be a finite number` });
    }
  }
  if (animate["loopFrames"] !== undefined) {
    if (!isFiniteNum(animate["loopFrames"]) || (animate["loopFrames"] as number) <= 0) {
      issues.push({
        path: `${path}.loopFrames`,
        message: "loopFrames must be a finite number > 0",
      });
    }
  }
  if (animate["delayFrames"] !== undefined) {
    if (!isFiniteNum(animate["delayFrames"]) || (animate["delayFrames"] as number) < 0) {
      issues.push({
        path: `${path}.delayFrames`,
        message: "delayFrames must be a finite number >= 0",
      });
    }
  }
  if (animate["direction"] !== undefined) {
    validateStringAnchor(
      animate["direction"],
      VECTOR_ANIMATION_DIRECTIONS,
      `${path}.direction`,
      issues,
    );
  }
}

function walkNodes(
  list: readonly unknown[],
  basePath: string,
  depth: number,
  counter: { total: number },
  issues: VectorSceneValidationIssue[],
): void {
  if (depth > VECTOR_SCENE_MAX_DEPTH) {
    issues.push({
      path: basePath,
      message: `scene nesting depth exceeds ${VECTOR_SCENE_MAX_DEPTH}`,
    });
    return;
  }
  for (let i = 0; i < list.length; i += 1) {
    const nodePath = `${basePath}[${i}]`;
    counter.total += 1;
    if (counter.total > VECTOR_SCENE_MAX_NODES) {
      issues.push({
        path: nodePath,
        message: `total node count exceeds ${VECTOR_SCENE_MAX_NODES}`,
      });
      return;
    }
    validateNode(list[i], nodePath, depth, counter, issues);
  }
}

function validateNode(
  node: unknown,
  nodePath: string,
  depth: number,
  counter: { total: number },
  issues: VectorSceneValidationIssue[],
): void {
  if (!isPlainRecord(node)) {
    issues.push({ path: nodePath, message: "node must be an object" });
    return;
  }
  rejectUnknownKeys(node, NODE_KEYS, "VectorSceneNode", nodePath, issues);
  if (typeof node["id"] !== "string" || node["id"].trim().length === 0) {
    issues.push({ path: `${nodePath}.id`, message: "node id must be a non-empty string" });
  }
  const kind = node["kind"];
  if (typeof kind !== "string" || !(VECTOR_NODE_KINDS as readonly string[]).includes(kind)) {
    issues.push({ path: `${nodePath}.kind`, message: `unsupported node kind ${String(kind)}` });
    return;
  }
  validatePaint(node["fill"], `${nodePath}.fill`, issues);
  validatePaint(node["stroke"], `${nodePath}.stroke`, issues);
  validateLocalUrlRef(node["clipPath"], `${nodePath}.clipPath`, issues);
  validateLocalUrlRef(node["mask"], `${nodePath}.mask`, issues);

  for (const key of [
    "x",
    "y",
    "width",
    "height",
    "rx",
    "ry",
    "cx",
    "cy",
    "r",
    "fontSize",
    "fontWeight",
    "strokeWidth",
    "strokeDashoffset",
    "x1",
    "y1",
    "x2",
    "y2",
    "opacity",
  ]) {
    if (node[key] !== undefined && !isFiniteNum(node[key])) {
      issues.push({ path: `${nodePath}.${key}`, message: `${key} must be a finite number` });
    }
  }
  if (
    node["pathLength"] !== undefined &&
    (!isFiniteNum(node["pathLength"]) || (node["pathLength"] as number) <= 0)
  ) {
    issues.push({
      path: `${nodePath}.pathLength`,
      message: "pathLength must be a finite number > 0",
    });
  }
  if (
    node["opacity"] !== undefined &&
    (node["opacity"] as number) < 0 &&
    isFiniteNum(node["opacity"])
  ) {
    issues.push({ path: `${nodePath}.opacity`, message: "opacity must be >= 0" });
  }
  validateStringAnchor(
    node["textAnchor"],
    ["start", "middle", "end"],
    `${nodePath}.textAnchor`,
    issues,
  );
  validateStringAnchor(
    node["strokeLinecap"],
    ["butt", "round", "square"],
    `${nodePath}.strokeLinecap`,
    issues,
  );
  validateStringAnchor(
    node["strokeLinejoin"],
    ["miter", "round", "bevel"],
    `${nodePath}.strokeLinejoin`,
    issues,
  );
  validateStringAnchor(node["fillRule"], ["nonzero", "evenodd"], `${nodePath}.fillRule`, issues);

  if (node["d"] !== undefined) {
    if (
      typeof node["d"] !== "string" ||
      node["d"].length === 0 ||
      node["d"].length > 8000 ||
      !SAFE_PATH_D_RE.test(node["d"])
    ) {
      issues.push({
        path: `${nodePath}.d`,
        message: "SVG path d contains disallowed characters or exceeds 8000 chars",
      });
    }
  }
  if (node["points"] !== undefined) {
    if (
      typeof node["points"] !== "string" ||
      node["points"].length === 0 ||
      !SAFE_POINTS_RE.test(node["points"])
    ) {
      issues.push({
        path: `${nodePath}.points`,
        message: "polygon points contain disallowed characters",
      });
    }
  }
  if (node["strokeDasharray"] !== undefined) {
    if (
      typeof node["strokeDasharray"] !== "string" ||
      !SAFE_DASH_RE.test(node["strokeDasharray"].trim())
    ) {
      issues.push({
        path: `${nodePath}.strokeDasharray`,
        message: "strokeDasharray must be numbers, commas/spaces, px, or none",
      });
    }
  }
  if (node["staticTransform"] !== undefined) {
    if (
      typeof node["staticTransform"] !== "string" ||
      !SAFE_TRANSFORM_RE.test(node["staticTransform"])
    ) {
      issues.push({
        path: `${nodePath}.staticTransform`,
        message: "staticTransform must be safe SVG matrix/translate/scale/rotate/skew functions",
      });
    }
  }
  if (node["href"] !== undefined) {
    if (typeof node["href"] !== "string" || !SAFE_HREF_RE.test(node["href"].trim())) {
      issues.push({
        path: `${nodePath}.href`,
        message: "href must be a local #id reference",
      });
    }
  }
  if (kind === "use" && node["href"] === undefined) {
    issues.push({ path: `${nodePath}.href`, message: 'kind "use" requires href="#id"' });
  }
  if (node["text"] !== undefined) {
    if (
      typeof node["text"] !== "string" ||
      node["text"].length > 500 ||
      UNSAFE_TEXT_RE.test(node["text"])
    ) {
      issues.push({
        path: `${nodePath}.text`,
        message: "text exceeds 500 chars or contains unsafe script/URL tokens",
      });
    }
  }
  validateNodeAnimation(node["animate"], `${nodePath}.animate`, issues);
  if (node["children"] !== undefined) {
    if (!Array.isArray(node["children"])) {
      issues.push({ path: `${nodePath}.children`, message: "children must be an array" });
    } else {
      walkNodes(node["children"], `${nodePath}.children`, depth + 1, counter, issues);
    }
  }
}

function validateDefs(
  defs: unknown,
  counter: { total: number },
  issues: VectorSceneValidationIssue[],
): void {
  if (defs === undefined) return;
  if (!Array.isArray(defs)) {
    issues.push({ path: "scene.defs", message: "defs must be an array" });
    return;
  }
  for (let i = 0; i < defs.length; i += 1) {
    const defPath = `scene.defs[${i}]`;
    const def = defs[i];
    if (!isPlainRecord(def)) {
      issues.push({ path: defPath, message: "def must be an object" });
      continue;
    }
    rejectUnknownKeys(def, DEF_KEYS, "VectorDef", defPath, issues);
    if (typeof def["id"] !== "string" || def["id"].trim().length === 0) {
      issues.push({ path: `${defPath}.id`, message: "def id must be a non-empty string" });
    }
    const kind = def["kind"];
    if (typeof kind !== "string" || !(VECTOR_DEF_KINDS as readonly string[]).includes(kind)) {
      issues.push({ path: `${defPath}.kind`, message: `unsupported def kind ${String(kind)}` });
      continue;
    }
    if (kind === "linearGradient" || kind === "radialGradient") {
      validateStringAnchor(def["units"], VECTOR_GRADIENT_UNITS, `${defPath}.units`, issues);
      for (const key of ["x1", "y1", "x2", "y2", "cx", "cy", "r", "fx", "fy"]) {
        if (def[key] !== undefined && !isFiniteNum(def[key])) {
          issues.push({ path: `${defPath}.${key}`, message: `${key} must be a finite number` });
        }
      }
      const stops = def["stops"];
      if (!Array.isArray(stops) || stops.length === 0) {
        issues.push({
          path: `${defPath}.stops`,
          message: "gradient def requires a non-empty stops array",
        });
      } else {
        for (let s = 0; s < stops.length; s += 1) {
          const stopPath = `${defPath}.stops[${s}]`;
          const stop = stops[s];
          if (!isPlainRecord(stop)) {
            issues.push({ path: stopPath, message: "gradient stop must be an object" });
            continue;
          }
          rejectUnknownKeys(stop, GRADIENT_STOP_KEYS, "VectorGradientStop", stopPath, issues);
          if (
            !isFiniteNum(stop["offset"]) ||
            (stop["offset"] as number) < 0 ||
            (stop["offset"] as number) > 1
          ) {
            issues.push({ path: `${stopPath}.offset`, message: "offset must be within [0, 1]" });
          }
          validateColor(stop["color"], `${stopPath}.color`, issues);
          if (stop["opacity"] !== undefined && !isFiniteNum(stop["opacity"])) {
            issues.push({ path: `${stopPath}.opacity`, message: "opacity must be finite" });
          }
        }
      }
    } else if (kind === "clipPath" || kind === "mask") {
      if (def["children"] !== undefined) {
        if (!Array.isArray(def["children"])) {
          issues.push({ path: `${defPath}.children`, message: "children must be an array" });
        } else {
          walkNodes(def["children"], `${defPath}.children`, 1, counter, issues);
        }
      } else {
        issues.push({ path: `${defPath}.children`, message: `${kind} def requires children` });
      }
    } else {
      const node = def["node"];
      if (node === undefined) {
        issues.push({ path: `${defPath}.node`, message: 'kind "node" def requires a node' });
      } else {
        counter.total += 1;
        validateNode(node, `${defPath}.node`, 1, counter, issues);
      }
    }
  }
}

/** Fail-closed pure-data structural & security validator for `VectorSceneData`. */
export function validateVectorSceneData(data: unknown): VectorSceneValidationResult {
  const issues: VectorSceneValidationIssue[] = [];
  if (!isPlainRecord(data)) {
    return { valid: false, issues: [{ path: "scene", message: "scene must be an object" }] };
  }
  rejectUnknownKeys(data, SCENE_KEYS, "VectorSceneData", "scene", issues);
  if (!isFiniteNum(data["viewBoxWidth"]) || (data["viewBoxWidth"] as number) <= 0) {
    issues.push({ path: "scene.viewBoxWidth", message: "viewBoxWidth must be > 0" });
  }
  if (!isFiniteNum(data["viewBoxHeight"]) || (data["viewBoxHeight"] as number) <= 0) {
    issues.push({ path: "scene.viewBoxHeight", message: "viewBoxHeight must be > 0" });
  }
  validateColor(data["background"], "scene.background", issues);
  validateColor(data["backgroundBottom"], "scene.backgroundBottom", issues);

  const counter = { total: 0 };
  validateDefs(data["defs"], counter, issues);

  const nodes = data["nodes"];
  if (!Array.isArray(nodes)) {
    issues.push({ path: "scene.nodes", message: "nodes must be an array" });
    return { valid: false, issues };
  }
  walkNodes(nodes, "scene.nodes", 1, counter, issues);
  return { valid: issues.length === 0, issues: Object.freeze(issues) };
}

/* ----------------------------------------------------------- evaluation */

/** Deterministic cubic-bezier curve coordinate for one axis. */
function bezierAxis(t: number, p1: number, p2: number): number {
  const mt = 1 - t;
  return 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t;
}

/**
 * Pure deterministic CSS `cubic-bezier(x1,y1,x2,y2)` solver.
 *
 * Uses a fixed 40-iteration bisection on x so the result is bit-identical for
 * the same input on every seek order (no random/iteration-count dependence).
 */
function cubicBezierEase(t: number, x1: number, y1: number, x2: number, y2: number): number {
  const target = t < 0 ? 0 : t > 1 ? 1 : t;
  if (target === 0 || target === 1) return target;
  let low = 0;
  let high = 1;
  let mid = target;
  for (let index = 0; index < 40; index += 1) {
    mid = (low + high) / 2;
    const x = bezierAxis(mid, x1, x2);
    if (x < target) {
      low = mid;
    } else {
      high = mid;
    }
  }
  // CSS cubic-bezier y control points may overshoot [0,1]; preserve that so
  // spring-like curves are not silently flattened.
  return bezierAxis(mid, y1, y2);
}

function applyEase(t: number, ease: VectorEaseKind | undefined): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  if (ease === undefined) return c;
  if (typeof ease === "object") {
    const [x1, y1, x2, y2] = ease.cubicBezier;
    return cubicBezierEase(c, x1, y1, x2, y2);
  }
  switch (ease) {
    case "easeOut":
      return 1 - Math.pow(1 - c, 3);
    case "spring": {
      if (c === 0 || c === 1) return c;
      return 1 - Math.exp(-6.5 * c) * Math.cos(Math.PI * 2.2 * c);
    }
    case "easeInOut":
      return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
    case "step-start":
      return 1;
    case "step-end":
      return c >= 1 ? 1 : 0;
    case "linear":
    default:
      return c;
  }
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/** Pure closed-form track evaluation at `frame` (random-seek bit-identical). */
export function evaluateVectorTrack(
  track: VectorAnimTrack | undefined,
  frame: number,
  fallback: number,
): number {
  if (track === undefined) return fallback;
  if (typeof track === "number") return round4(track);
  if (Array.isArray(track)) {
    const sorted = [...track].sort((a, b) => a.frame - b.frame);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    if (first === undefined || last === undefined) return fallback;
    if (frame <= first.frame) return round4(first.value);
    if (frame >= last.frame) return round4(last.value);
    for (let i = 0; i < sorted.length - 1; i += 1) {
      const a = sorted[i]!;
      const b = sorted[i + 1]!;
      if (frame >= a.frame && frame <= b.frame) {
        const span = Math.max(1e-6, b.frame - a.frame);
        const eased = applyEase((frame - a.frame) / span, b.ease ?? a.ease);
        return round4(a.value + (b.value - a.value) * eased);
      }
    }
    return round4(last.value);
  }
  const waveTrack = track as VectorWaveTrack;
  const base = waveTrack.base ?? fallback;
  const phase = waveTrack.phase ?? 0;
  const angle = (Math.PI * 2 * frame) / waveTrack.periodFrames + phase;
  const osc = waveTrack.wave === "cos" ? Math.cos(angle) : Math.sin(angle);
  return round4(base + waveTrack.amp * osc);
}

function trackEndFrame(track: VectorAnimTrack | undefined): number {
  if (track === undefined || typeof track === "number") return 0;
  if (Array.isArray(track)) {
    let max = 0;
    for (const keyframe of track) {
      if (keyframe.frame > max) max = keyframe.frame;
    }
    return max;
  }
  return 0;
}

function animationDurationFrames(anim: VectorNodeAnimation): number {
  let max = anim.loopFrames ?? 0;
  for (const track of [
    anim.tx,
    anim.ty,
    anim.scale,
    anim.scaleX,
    anim.scaleY,
    anim.rotateDeg,
    anim.opacity,
    anim.strokeDashoffset,
  ]) {
    const end = trackEndFrame(track);
    if (end > max) max = end;
  }
  return max;
}

function isReversed(direction: VectorAnimationDirection, iteration: number): boolean {
  switch (direction) {
    case "reverse":
      return true;
    case "alternate":
      return iteration % 2 === 1;
    case "alternate-reverse":
      return iteration % 2 === 0;
    case "normal":
    default:
      return false;
  }
}

/**
 * Resolve the animation-local frame for `anim` at absolute `frame`, applying
 * `delayFrames`, `loopFrames`, and CSS `direction` exactly and deterministically.
 */
function resolveAnimationFrame(anim: VectorNodeAnimation, frame: number): number {
  const delay = anim.delayFrames ?? 0;
  const relative = frame - delay;
  const direction = anim.direction ?? "normal";
  const loop = anim.loopFrames;
  if (loop !== undefined && loop > 0) {
    if (relative <= 0) {
      return isReversed(direction, 0) ? loop : 0;
    }
    const iteration = Math.floor(relative / loop);
    let phase = relative - iteration * loop;
    if (isReversed(direction, iteration)) {
      phase = loop - phase;
    }
    return phase;
  }
  const duration = animationDurationFrames(anim);
  if (relative <= 0) {
    // Non-looping `reverse` / `alternate-reverse` hold the END of the
    // timeline before the delay elapses, mirroring the looping branch above.
    return isReversed(direction, 0) ? duration : 0;
  }
  if (direction === "normal") return relative;
  if (duration <= 0) return relative;
  const clamped = Math.min(relative, duration);
  return isReversed(direction, 0) ? duration - clamped : clamped;
}

/** Evaluate deterministic transform & opacity for one `VectorSceneNode` at `frame`. */
export function evaluateNodeTransform(
  node: VectorSceneNode,
  frame: number,
): EvaluatedVectorTransform {
  const anim = node.animate;
  const baseOpacity = node.opacity ?? 1;
  if (anim === undefined) {
    return {
      tx: 0,
      ty: 0,
      scaleX: 1,
      scaleY: 1,
      rotateDeg: 0,
      opacity: round4(Math.max(0, Math.min(1, baseOpacity))),
      pivotX: 0,
      pivotY: 0,
    };
  }
  const localFrame = resolveAnimationFrame(anim, frame);
  const uniformScale = evaluateVectorTrack(anim.scale, localFrame, 1);
  const scaleX =
    anim.scaleX !== undefined ? evaluateVectorTrack(anim.scaleX, localFrame, 1) : uniformScale;
  const scaleY =
    anim.scaleY !== undefined ? evaluateVectorTrack(anim.scaleY, localFrame, 1) : uniformScale;
  const opacity = evaluateVectorTrack(anim.opacity, localFrame, baseOpacity);
  const evaluated: EvaluatedVectorTransform = {
    tx: evaluateVectorTrack(anim.tx, localFrame, 0),
    ty: evaluateVectorTrack(anim.ty, localFrame, 0),
    scaleX,
    scaleY,
    rotateDeg: evaluateVectorTrack(anim.rotateDeg, localFrame, 0),
    opacity: round4(Math.max(0, Math.min(1, opacity))),
    pivotX: anim.pivotX ?? 0,
    pivotY: anim.pivotY ?? 0,
    ...(anim.strokeDashoffset !== undefined
      ? {
          strokeDashoffset: evaluateVectorTrack(
            anim.strokeDashoffset,
            localFrame,
            node.strokeDashoffset ?? 0,
          ),
        }
      : {}),
  };
  return evaluated;
}

/* --------------------------------------------------- instance namespace (A04) */

/** Prefix for the per-instance internal SVG ids emitted by the vector renderer. */
export const VECTOR_SCENE_ID_NAMESPACE_PREFIX = "vm-vector-scene-bg";

export interface DeriveVectorSceneNamespaceInput {
  /**
   * The stable invocation-instance id supplied by the host. When present it is
   * sanitized into a deterministic SVG-id-safe segment.
   */
  readonly instanceKey?: string;
  /** The scene payload, used for the deterministic fallback key. */
  readonly scene: VectorSceneData;
  /** Layer position, used for the deterministic fallback key. */
  readonly x?: number;
  readonly y?: number;
  readonly zIndex?: number;
}

function svgSafeSegment(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : fallback;
}

/** Stable FNV-1a hash used only for the deterministic scene/position fallback. */
function namespaceHash(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Derive the per-instance namespace that scopes a vector scene's internal SVG
 * ids (`defs` / `linearGradient` / node ids).
 *
 * Two `vcg.vector.scene` instances on the same shot must never share
 * `#vm-vector-scene-bg`. The host passes the invocation's stable `instanceId`
 * as `instanceKey`; direct callers without one fall back to a deterministic
 * hash of the scene payload and layer position (so a restart is identical).
 */
export function deriveVectorSceneNamespace(input: DeriveVectorSceneNamespaceInput): string {
  if (typeof input.instanceKey === "string" && input.instanceKey.trim().length > 0) {
    return svgSafeSegment(input.instanceKey, "instance");
  }
  const key = JSON.stringify([input.scene, input.x ?? 0, input.y ?? 0, input.zIndex ?? 0]);
  return `scene-${namespaceHash(key)}`;
}
