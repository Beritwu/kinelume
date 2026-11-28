// M4-01 Asset Compiler — deterministic animated-SVG/CSS → `vcg.vector.scene`.
//
// The compiler is a pure, zero-eval, zero-network string parser. It executes the
// exact CSS keyframe subset the native renderer can reproduce and records every
// authored feature it cannot execute as a structured `CompilerCapabilityGap`.
// It NEVER invents generic motion (no `sin` bobbing substitute).

import {
  validateVectorSceneData,
  type VectorAnimationDirection,
  type VectorDef,
  type VectorEaseKind,
  type VectorGradientStop,
  type VectorKeyframe,
  type VectorNodeAnimation,
  type VectorNodeKind,
  type VectorSceneData,
  type VectorSceneNode,
} from "../vector-scene/contract.js";
import type { CompileSvgOptions, CompileSvgResult, CompilerCapabilityGap } from "./contract.js";
import {
  buildConversionFidelityReport,
  emptyCompilerStats,
  type CompilerStats,
} from "./fidelity.js";

const DEFAULT_FPS = 30;
const MAX_VAR_DEPTH = 12;
const MAX_KEYFRAMES_PER_TRACK = 32;

/* ------------------------------------------------------------ text helpers */

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body] ?? match;
  });
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/* ------------------------------------------------------------ XML parsing */

interface RawElement {
  readonly tag: string;
  readonly attrs: Record<string, string>;
  readonly children: RawElement[];
  text: string;
}

const VOID_TAGS: ReadonlySet<string> = new Set([
  "rect",
  "circle",
  "ellipse",
  "line",
  "path",
  "polygon",
  "polyline",
  "use",
  "stop",
  "image",
]);

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw)) !== null) {
    const key = match[1]!.toLowerCase();
    const value = decodeEntities((match[2] ?? match[3] ?? "").trim());
    if (key.startsWith("on") || /(?:javascript|vbscript|data|https?):/i.test(value)) {
      continue;
    }
    attrs[key] = value;
  }
  return attrs;
}

function parseXml(markup: string): RawElement {
  const root: RawElement = { tag: "#root", attrs: {}, children: [], text: "" };
  const stack: RawElement[] = [root];
  const tokenRe =
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[?!][^>]*>|<(\/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  let match: RegExpExecArray | null;
  let lastIndex = 0;
  while ((match = tokenRe.exec(markup)) !== null) {
    const textChunk = markup.slice(lastIndex, match.index);
    if (textChunk.length > 0) {
      const top = stack[stack.length - 1]!;
      top.text += decodeEntities(textChunk);
    }
    lastIndex = tokenRe.lastIndex;
    if (match[2] === undefined) {
      // Comment / declaration / CDATA.
      continue;
    }
    const isClosing = match[1] === "/";
    const tag = match[2]!.toLowerCase();
    const selfClosing = match[4] === "/" || VOID_TAGS.has(tag) || tag.startsWith("fe");
    if (isClosing) {
      for (let index = stack.length - 1; index >= 1; index -= 1) {
        if (stack[index]!.tag === tag) {
          stack.length = index;
          break;
        }
      }
      continue;
    }
    const element: RawElement = {
      tag,
      attrs: parseAttrs(match[3] ?? ""),
      children: [],
      text: "",
    };
    stack[stack.length - 1]!.children.push(element);
    if (!selfClosing) stack.push(element);
  }
  return root;
}

function findFirst(element: RawElement, tag: string): RawElement | null {
  if (element.tag === tag) return element;
  for (const child of element.children) {
    const found = findFirst(child, tag);
    if (found !== null) return found;
  }
  return null;
}

/* ------------------------------------------------------------ security stripping */

const DANGEROUS_BLOCK_RE =
  /<(script|foreignObject|iframe|object|embed|audio|video)\b[^>]*>[\s\S]*?<\/\1>/gi;
const DANGEROUS_STRAY_RE =
  /<\/?(?:script|foreignObject|iframe|object|embed|audio|video)\b[^>]*\/?>/gi;
const IMAGE_SELF_RE = /<image\b[^>]*\/?>/gi;

function stripDangerous(
  markup: string,
  strippedTags: string[],
  gaps: CompilerCapabilityGap[],
): string {
  let cleaned = markup.replace(DANGEROUS_BLOCK_RE, (_match, tag: string) => {
    strippedTags.push(tag.toLowerCase());
    return "";
  });
  cleaned = cleaned.replace(DANGEROUS_STRAY_RE, (match) => {
    const tag = /^<\/?([A-Za-z]+)/.exec(match)?.[1];
    if (tag !== undefined) strippedTags.push(tag.toLowerCase());
    return "";
  });
  cleaned = cleaned.replace(IMAGE_SELF_RE, (match) => {
    strippedTags.push("image");
    const id = /id\s*=\s*["']([^"']+)["']/i.exec(match)?.[1];
    gaps.push({
      code: "svg-image-unsupported",
      feature: "<image>",
      message:
        "raster <image> references are not part of the pure-data vector socket; embedded raster assets must go through the CAS asset library.",
      ...(id !== undefined ? { path: `#${id}` } : {}),
    });
    return "";
  });
  return cleaned;
}

/* ------------------------------------------------------------ CSS scanning */

interface CssBlock {
  readonly selector: string;
  readonly body: string;
}

interface CssScan {
  readonly blocks: readonly CssBlock[];
  readonly keyframes: ReadonlyMap<string, string>;
  readonly unsupportedAtRules: readonly string[];
}

function findMatchingBrace(text: string, openIndex: number): number {
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return text.length - 1;
}

function scanCss(css: string): CssScan {
  const blocks: CssBlock[] = [];
  const keyframes = new Map<string, string>();
  const unsupportedAtRules: string[] = [];
  let index = 0;
  while (index < css.length) {
    const open = css.indexOf("{", index);
    if (open === -1) break;
    const selector = css
      .slice(index, open)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .trim();
    const close = findMatchingBrace(css, open);
    const body = css.slice(open + 1, close);
    index = close + 1;
    if (selector.startsWith("@keyframes") || selector.startsWith("@-webkit-keyframes")) {
      const name = selector.replace(/^@(?:-webkit-)?keyframes\s+/, "").trim();
      if (name.length > 0) keyframes.set(name, body);
      continue;
    }
    if (selector.startsWith("@")) {
      unsupportedAtRules.push(selector.split(/\s+/)[0] ?? selector);
      continue;
    }
    if (selector.length > 0) blocks.push({ selector, body });
  }
  return { blocks, keyframes, unsupportedAtRules };
}

function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
    if (char === delimiter && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim().length > 0) parts.push(current);
  return parts;
}

function parseDeclarations(body: string): Record<string, string> {
  const declarations: Record<string, string> = {};
  for (const part of splitTopLevel(body, ";")) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    const prop = part.slice(0, colon).trim().toLowerCase();
    const value = part.slice(colon + 1).trim();
    if (prop.length > 0 && value.length > 0) declarations[prop] = value;
  }
  return declarations;
}

/* ------------------------------------------------------------ CSS values */

const COLOR_OR_URL_RE =
  /^(?:none|transparent|currentColor|#[0-9a-f]{3}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|url\(\s*#[A-Za-z0-9_.:-]+\s*\))$/i;

const SAFE_TRANSFORM_RE =
  /^(?:\s*(?:matrix|translate|translateX|translateY|scale|scaleX|scaleY|rotate|skewX|skewY)\(\s*[-+0-9.eE,\s]+\)\s*)+$/;

interface LengthValue {
  readonly value: number;
  readonly unit: "px" | "deg" | "rad" | "turn" | "percent" | "unitless";
}

function parseLengthValue(raw: string): LengthValue | null {
  const match = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(px|deg|rad|turn|%)?$/.exec(
    raw.trim(),
  );
  if (match === null) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const suffix = match[2];
  if (suffix === undefined) return { value, unit: "unitless" };
  if (suffix === "px") return { value, unit: "px" };
  if (suffix === "deg") return { value, unit: "deg" };
  if (suffix === "rad") return { value, unit: "rad" };
  if (suffix === "turn") return { value, unit: "turn" };
  return { value, unit: "percent" };
}

function angleDegrees(raw: string): number | null {
  const parsed = parseLengthValue(raw);
  if (parsed === null) return null;
  if (parsed.unit === "deg" || parsed.unit === "unitless") return parsed.value;
  if (parsed.unit === "rad") return (parsed.value * 180) / Math.PI;
  if (parsed.unit === "turn") return parsed.value * 360;
  return null;
}

function translatePx(raw: string): number | null {
  const parsed = parseLengthValue(raw);
  if (parsed === null) return null;
  if (parsed.unit === "px" || parsed.unit === "unitless") return parsed.value;
  return null;
}

function unitInterval(raw: string): number | null {
  const parsed = parseLengthValue(raw);
  if (parsed === null) return null;
  if (parsed.unit === "percent") return parsed.value / 100;
  if (parsed.unit === "unitless" || parsed.unit === "px") return parsed.value;
  return null;
}

/* ------------------------------------------------------------ compiler ctx */

interface KeyframeStop {
  readonly percent: number;
  readonly declarations: Readonly<Record<string, string>>;
}

interface AnimationSpec {
  readonly name: string;
  readonly durationMs: number;
  readonly timing: VectorEaseKind;
  readonly delayMs: number;
  readonly iterationCount: number | "infinite";
  readonly direction: VectorAnimationDirection;
  readonly transformOrigin?: string;
}

interface CssRule {
  paint: Record<string, string>;
  animation?: AnimationSpec;
  transformOrigin?: string;
}

interface CompilerContext {
  readonly gaps: CompilerCapabilityGap[];
  readonly stats: CompilerStats;
  readonly vars: ReadonlyMap<string, string>;
  readonly keyframes: ReadonlyMap<string, KeyframeStop[]>;
  readonly rules: ReadonlyMap<string, CssRule>;
  readonly fps: number;
}

function pushGap(
  ctx: { readonly gaps: CompilerCapabilityGap[] },
  gap: CompilerCapabilityGap,
): void {
  ctx.gaps.push(gap);
}

function resolveVars(value: string, ctx: CompilerContext, path: string, depth = 0): string {
  if (!value.includes("var(")) return value;
  if (depth > MAX_VAR_DEPTH) {
    pushGap(ctx, {
      code: "css-var-recursion",
      feature: "var()",
      message: "CSS custom property expansion exceeded the recursion limit",
      path,
    });
    return value;
  }
  return value.replace(
    /var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^()]*))?\)/g,
    (match, name: string, fallback: string | undefined) => {
      ctx.stats.varsTotal += 1;
      const resolved = ctx.vars.get(name);
      if (resolved !== undefined) {
        return resolveVars(resolved, ctx, path, depth + 1);
      }
      if (fallback !== undefined) {
        return resolveVars(fallback, ctx, path, depth + 1);
      }
      ctx.stats.varsUnresolved += 1;
      pushGap(ctx, {
        code: "css-var-unresolved",
        feature: `var(${name})`,
        message: `CSS custom property ${name} is not defined and has no fallback`,
        path,
      });
      return "";
    },
  );
}

function parsePaint(
  raw: string | undefined,
  ctx: CompilerContext,
  path: string,
): string | undefined {
  if (raw === undefined) return undefined;
  const resolved = resolveVars(raw, ctx, path).trim();
  if (resolved.length === 0) return undefined;
  if (!COLOR_OR_URL_RE.test(resolved)) {
    pushGap(ctx, {
      code: "svg-paint-unsupported",
      feature: resolved,
      message: "paint is not a color or a local url(#id) reference",
      path,
    });
    return undefined;
  }
  return resolved;
}

/* ------------------------------------------------------------ CSS animation parsing */

const TIMING_KEYWORDS: ReadonlySet<string> = new Set([
  "linear",
  "ease",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "step-start",
  "step-end",
]);

const DIRECTION_KEYWORDS: ReadonlySet<string> = new Set([
  "normal",
  "reverse",
  "alternate",
  "alternate-reverse",
]);

const FILL_MODE_KEYWORDS: ReadonlySet<string> = new Set(["none", "forwards", "backwards", "both"]);

const PLAY_STATE_KEYWORDS: ReadonlySet<string> = new Set(["running", "paused"]);

const TIME_RE = /^([-+]?(?:\d+\.?\d*|\.\d+))(ms|s)$/;
const NUMBER_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)$/;

function parseCubicBezier(raw: string): VectorEaseKind | null {
  const match = /^cubic-bezier\(([^)]*)\)$/i.exec(raw.trim());
  if (match === null) return null;
  const parts = splitTopLevel(match[1]!, ",").map((entry) => Number(entry.trim()));
  if (parts.length !== 4 || !parts.every((entry) => Number.isFinite(entry))) return null;
  const [x1, y1, x2, y2] = parts as [number, number, number, number];
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) return null;
  return { cubicBezier: [x1, y1, x2, y2] };
}

function parseTimingFunction(raw: string): VectorEaseKind | null {
  const value = raw.trim();
  if (value.startsWith("cubic-bezier(")) return parseCubicBezier(value);
  if (/^steps\(/i.test(value)) return null;
  switch (value) {
    case "linear":
      return "linear";
    case "ease":
      return { cubicBezier: [0.25, 0.1, 0.25, 1] };
    case "ease-in":
      return { cubicBezier: [0.42, 0, 1, 1] };
    case "ease-out":
    case "easeOut":
      return "easeOut";
    case "ease-in-out":
    case "easeInOut":
      return "easeInOut";
    case "step-start":
      return "step-start";
    case "step-end":
      return "step-end";
    case "spring":
      return "spring";
    default:
      return null;
  }
}

function splitAnimationTokens(value: string): string[] {
  const tokens: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of value.trim()) {
    if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(char) && depth === 0) {
      if (current.length > 0) tokens.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function timeToMs(raw: string): number | null {
  const match = TIME_RE.exec(raw.trim());
  if (match === null) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  return match[2] === "s" ? value * 1000 : value;
}

function parseAnimationShorthand(
  raw: string,
  ctx: CompilerContext,
  path: string,
): AnimationSpec | null {
  if (splitTopLevel(raw, ",").length > 1) {
    pushGap(ctx, {
      code: "css-multiple-animations-unsupported",
      feature: "animation shorthand list",
      message: "multiple comma-separated animations are not supported",
      path,
    });
    return null;
  }
  let durationMs: number | null = null;
  let delayMs = 0;
  let timing: VectorEaseKind = "linear";
  let timingSet = false;
  let iterationCount: number | "infinite" = 1;
  let direction: VectorAnimationDirection = "normal";
  let name: string | null = null;
  for (const token of splitAnimationTokens(raw)) {
    const time = timeToMs(token);
    if (time !== null) {
      if (durationMs === null) durationMs = time;
      else delayMs = time;
      continue;
    }
    if (token === "infinite") {
      iterationCount = "infinite";
      continue;
    }
    if (NUMBER_RE.test(token)) {
      iterationCount = Number(token);
      continue;
    }
    if (DIRECTION_KEYWORDS.has(token)) {
      direction = token as VectorAnimationDirection;
      continue;
    }
    if (PLAY_STATE_KEYWORDS.has(token)) {
      pushGap(ctx, {
        code: "css-animation-play-state-unsupported",
        feature: `animation-play-state: ${token}`,
        message: "paused/running animation play state is not part of the deterministic track model",
        path,
      });
      continue;
    }
    if (FILL_MODE_KEYWORDS.has(token) && name !== null) {
      pushGap(ctx, {
        code: "css-animation-fill-mode-unsupported",
        feature: `animation-fill-mode: ${token}`,
        message: "animation fill-mode is not part of the deterministic track model",
        path,
      });
      continue;
    }
    if (TIMING_KEYWORDS.has(token) || token.startsWith("cubic-bezier(")) {
      const parsed = parseTimingFunction(token);
      if (parsed === null) {
        pushGap(ctx, {
          code: "css-timing-function-unsupported",
          feature: `animation-timing-function: ${token}`,
          message: "timing function is not supported by the deterministic evaluator",
          path,
        });
      } else {
        timing = parsed;
        timingSet = true;
      }
      continue;
    }
    if (name === null) {
      name = token;
      continue;
    }
    pushGap(ctx, {
      code: "css-animation-token-unsupported",
      feature: token,
      message: "unrecognized token in the animation shorthand",
      path,
    });
  }
  if (name === null) {
    pushGap(ctx, {
      code: "css-animation-name-missing",
      feature: "animation",
      message: "animation has no keyframes name",
      path,
    });
    return null;
  }
  if (durationMs === null) {
    pushGap(ctx, {
      code: "css-animation-duration-missing",
      feature: `animation: ${raw}`,
      message: "animation has no duration",
      path,
    });
    return null;
  }
  if (!timingSet) timing = "linear";
  return { name, durationMs, timing, delayMs, iterationCount, direction };
}

function buildAnimationFromLonghands(
  declarations: Readonly<Record<string, string>>,
  ctx: CompilerContext,
  path: string,
): AnimationSpec | null {
  const name = declarations["animation-name"];
  if (name === undefined) return null;
  const duration = timeToMs(declarations["animation-duration"] ?? "");
  if (duration === null) {
    pushGap(ctx, {
      code: "css-animation-duration-missing",
      feature: "animation-duration",
      message: "animation-name requires a duration",
      path,
    });
    return null;
  }
  const timing =
    declarations["animation-timing-function"] === undefined
      ? "linear"
      : parseTimingFunction(declarations["animation-timing-function"]);
  if (timing === null) {
    pushGap(ctx, {
      code: "css-timing-function-unsupported",
      feature: declarations["animation-timing-function"] ?? "",
      message: "timing function is not supported by the deterministic evaluator",
      path,
    });
    return null;
  }
  const delay = declarations["animation-delay"];
  const delayMs = delay === undefined ? 0 : (timeToMs(delay) ?? 0);
  const iterationRaw = declarations["animation-iteration-count"];
  const iterationCount: number | "infinite" =
    iterationRaw === undefined
      ? 1
      : iterationRaw === "infinite"
        ? "infinite"
        : Number(iterationRaw);
  const directionRaw = declarations["animation-direction"];
  const direction: VectorAnimationDirection =
    directionRaw !== undefined && DIRECTION_KEYWORDS.has(directionRaw)
      ? (directionRaw as VectorAnimationDirection)
      : "normal";
  return { name, durationMs: duration, timing, delayMs, iterationCount, direction };
}

const PRESENTATION_PROPS: ReadonlySet<string> = new Set([
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "stroke-dashoffset",
  "opacity",
  "fill-rule",
]);

function parseCssRules(
  css: string,
  ctx: CompilerContext,
  vars: Map<string, string>,
): { rules: Map<string, CssRule>; keyframes: Map<string, KeyframeStop[]> } {
  const scanned = scanCss(css);
  const rules = new Map<string, CssRule>();
  for (const atRule of scanned.unsupportedAtRules) {
    pushGap(ctx, {
      code: "css-at-rule-unsupported",
      feature: atRule,
      message: "CSS at-rules other than @keyframes are not supported",
    });
  }
  for (const block of scanned.blocks) {
    const selectors = block.selector.split(",").map((entry) => entry.trim());
    const declarations = parseDeclarations(block.body);
    if (selectors.some((selector) => selector === ":root")) {
      for (const [prop, value] of Object.entries(declarations)) {
        if (prop.startsWith("--")) {
          vars.set(prop, value);
        } else {
          pushGap(ctx, {
            code: "css-root-property-unsupported",
            feature: prop,
            message: "only custom properties are supported inside :root",
            path: ":root",
          });
        }
      }
      continue;
    }
    for (const selector of selectors) {
      const key = classifySelector(selector);
      if (key === null) {
        pushGap(ctx, {
          code: "css-selector-unsupported",
          feature: selector,
          message: "only simple #id, .class, tag and * selectors are supported",
          path: selector,
        });
        continue;
      }
      const rule: CssRule = rules.get(key) ?? { paint: {} };
      const longhands: Record<string, string> = {};
      for (const [prop, value] of Object.entries(declarations)) {
        if (prop === "animation") {
          const spec = parseAnimationShorthand(value, ctx, key);
          if (spec !== null) rule.animation = spec;
        } else if (prop.startsWith("animation-")) {
          longhands[prop] = value;
        } else if (prop === "transform-origin") {
          rule.transformOrigin = value;
        } else if (PRESENTATION_PROPS.has(prop)) {
          rule.paint[prop] = value;
        } else if (prop.startsWith("--")) {
          // Scoped custom properties are not evaluated; surface rather than guess.
          pushGap(ctx, {
            code: "css-custom-property-scope-unsupported",
            feature: prop,
            message: "custom properties are only resolved from :root",
            path: key,
          });
        } else {
          pushGap(ctx, {
            code: "css-property-unsupported",
            feature: `${key} { ${prop}: ${value} }`,
            message: "CSS property is not executed by the vector compiler",
            path: key,
          });
        }
      }
      if (Object.keys(longhands).length > 0) {
        const spec = buildAnimationFromLonghands(longhands, ctx, key);
        if (spec !== null) rule.animation = spec;
      }
      rules.set(key, rule);
    }
  }
  const keyframes = new Map<string, KeyframeStop[]>();
  for (const [name, body] of scanned.keyframes) {
    keyframes.set(name, parseKeyframeStops(body, ctx, name));
  }
  return { rules, keyframes };
}

function classifySelector(selector: string): string | null {
  const trimmed = selector.trim();
  if (trimmed === "*") return "*";
  if (/^#[A-Za-z_][\w-]*$/.test(trimmed)) return trimmed;
  if (/^\.[A-Za-z_][\w-]*$/.test(trimmed)) return trimmed;
  if (/^[A-Za-z][\w-]*$/.test(trimmed)) return trimmed;
  return null;
}

function parseKeyframeStops(body: string, ctx: CompilerContext, name: string): KeyframeStop[] {
  const stops: KeyframeStop[] = [];
  let index = 0;
  while (index < body.length) {
    const open = body.indexOf("{", index);
    if (open === -1) break;
    const selector = body.slice(index, open).trim();
    const close = findMatchingBrace(body, open);
    const declarations = parseDeclarations(body.slice(open + 1, close));
    index = close + 1;
    for (const part of selector.split(",")) {
      const token = part.trim().toLowerCase();
      let percent: number | null = null;
      if (token === "from") percent = 0;
      else if (token === "to") percent = 100;
      else {
        const match = /^(\d+(?:\.\d+)?)%$/.exec(token);
        if (match !== null) percent = Number(match[1]);
      }
      if (percent === null) {
        pushGap(ctx, {
          code: "css-keyframe-selector-unsupported",
          feature: `@keyframes ${name} { ${token} }`,
          message: "keyframe selectors must be from/to or a percentage",
          path: `@keyframes ${name}`,
        });
        continue;
      }
      stops.push({ percent, declarations });
    }
  }
  return stops.sort((left, right) => left.percent - right.percent);
}

/* ------------------------------------------------------------ transforms */

interface TransformValues {
  readonly tx: number;
  readonly ty: number;
  readonly rotateDeg: number;
  readonly scaleX: number;
  readonly scaleY: number;
}

const IDENTITY_TRANSFORM: TransformValues = {
  tx: 0,
  ty: 0,
  rotateDeg: 0,
  scaleX: 1,
  scaleY: 1,
};

function parseTransformFunctions(
  raw: string,
  ctx: CompilerContext,
  path: string,
): TransformValues | null {
  const values = { ...IDENTITY_TRANSFORM };
  const functionRe = /([A-Za-z0-9]+)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  let consumed = 0;
  let mutated = false;
  while ((match = functionRe.exec(raw)) !== null) {
    const between = raw.slice(consumed, match.index).trim();
    if (between.length > 0 && between !== ",") return null;
    consumed = functionRe.lastIndex;
    const name = match[1]!;
    const args = splitTopLevel(match[2]!, ",")
      .flatMap((entry) => entry.trim().split(/\s+/))
      .filter((entry) => entry.length > 0);
    mutated = true;
    switch (name) {
      case "translate": {
        const x = args[0] === undefined ? 0 : translatePx(args[0]);
        const y = args[1] === undefined ? 0 : translatePx(args[1]);
        if (x === null || y === null) return null;
        values.tx = x;
        values.ty = y;
        break;
      }
      case "translateX": {
        const x = args[0] === undefined ? 0 : translatePx(args[0]);
        if (x === null) return null;
        values.tx = x;
        break;
      }
      case "translateY": {
        const y = args[0] === undefined ? 0 : translatePx(args[0]);
        if (y === null) return null;
        values.ty = y;
        break;
      }
      case "scale": {
        const sx = args[0] === undefined ? 1 : unitInterval(args[0]);
        const sy = args[1] === undefined ? sx : unitInterval(args[1]);
        if (sx === null || sy === null) return null;
        values.scaleX = sx;
        values.scaleY = sy;
        break;
      }
      case "scaleX": {
        const sx = args[0] === undefined ? 1 : unitInterval(args[0]);
        if (sx === null) return null;
        values.scaleX = sx;
        break;
      }
      case "scaleY": {
        const sy = args[0] === undefined ? 1 : unitInterval(args[0]);
        if (sy === null) return null;
        values.scaleY = sy;
        break;
      }
      case "rotate": {
        const angle = args[0] === undefined ? 0 : angleDegrees(args[0]);
        if (angle === null) return null;
        values.rotateDeg = angle;
        break;
      }
      default:
        pushGap(ctx, {
          code: "css-transform-function-unsupported",
          feature: `${name}()`,
          message: "transform function is not executable by the deterministic evaluator",
          path,
        });
        return null;
    }
  }
  if (!mutated && raw.trim().length > 0) return null;
  return values;
}

/* ------------------------------------------------------------ bbox measuring */

interface BoundingBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly known: boolean;
}

const UNKNOWN_BOX: BoundingBox = { x: 0, y: 0, width: 0, height: 0, known: false };

function numbersInPath(d: string): number[] {
  const matches = d.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (matches === null) return [];
  return matches.map(Number).filter((entry) => Number.isFinite(entry));
}

function measureNodeBBox(
  node: VectorSceneNode,
  defsById: ReadonlyMap<string, VectorDef>,
): BoundingBox {
  switch (node.kind) {
    case "rect":
      return {
        x: node.x ?? 0,
        y: node.y ?? 0,
        width: node.width ?? 0,
        height: node.height ?? 0,
        known: true,
      };
    case "circle": {
      const r = node.r ?? 0;
      return {
        x: (node.cx ?? 0) - r,
        y: (node.cy ?? 0) - r,
        width: 2 * r,
        height: 2 * r,
        known: true,
      };
    }
    case "ellipse": {
      const rx = node.rx ?? 0;
      const ry = node.ry ?? 0;
      return {
        x: (node.cx ?? 0) - rx,
        y: (node.cy ?? 0) - ry,
        width: 2 * rx,
        height: 2 * ry,
        known: true,
      };
    }
    case "line": {
      const x1 = node.x1 ?? 0;
      const y1 = node.y1 ?? 0;
      const x2 = node.x2 ?? 0;
      const y2 = node.y2 ?? 0;
      return {
        x: Math.min(x1, x2),
        y: Math.min(y1, y2),
        width: Math.abs(x2 - x1),
        height: Math.abs(y2 - y1),
        known: true,
      };
    }
    case "polygon": {
      const nums = numbersInPath(node.points ?? "");
      if (nums.length < 2) return UNKNOWN_BOX;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let index = 0; index + 1 < nums.length; index += 2) {
        minX = Math.min(minX, nums[index]!);
        maxX = Math.max(maxX, nums[index]!);
        minY = Math.min(minY, nums[index + 1]!);
        maxY = Math.max(maxY, nums[index + 1]!);
      }
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY, known: true };
    }
    case "path": {
      const nums = numbersInPath(node.d ?? "");
      if (nums.length < 2) return UNKNOWN_BOX;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let index = 0; index + 1 < nums.length; index += 2) {
        minX = Math.min(minX, nums[index]!);
        maxX = Math.max(maxX, nums[index]!);
        minY = Math.min(minY, nums[index + 1]!);
        maxY = Math.max(maxY, nums[index + 1]!);
      }
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY, known: true };
    }
    case "group": {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const child of node.children ?? []) {
        const box = measureNodeBBox(child, defsById);
        if (!box.known) continue;
        minX = Math.min(minX, box.x);
        minY = Math.min(minY, box.y);
        maxX = Math.max(maxX, box.x + box.width);
        maxY = Math.max(maxY, box.y + box.height);
      }
      if (minX === Infinity) return UNKNOWN_BOX;
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY, known: true };
    }
    case "use": {
      const href = node.href;
      if (href === undefined) return UNKNOWN_BOX;
      const def = defsById.get(href.replace(/^#/, ""));
      if (def === undefined) return UNKNOWN_BOX;
      if (def.kind === "node" && def.node !== undefined) {
        return measureNodeBBox(def.node, defsById);
      }
      if (Array.isArray(def.children)) {
        return measureNodeBBox({ id: def.id, kind: "group", children: def.children }, defsById);
      }
      return UNKNOWN_BOX;
    }
    case "text":
    default:
      return UNKNOWN_BOX;
  }
}

interface OriginComponent {
  readonly kind: "percent" | "px" | "keyword";
  readonly value: number | string;
}

function parseOriginComponent(raw: string): OriginComponent | null {
  const value = raw.trim().toLowerCase();
  const keywordMap: Readonly<Record<string, number | string>> = {
    left: 0,
    top: 0,
    center: "center",
    right: 100,
    bottom: 100,
  };
  if (value in keywordMap) {
    const mapped = keywordMap[value]!;
    return typeof mapped === "number"
      ? { kind: "percent", value: mapped }
      : { kind: "keyword", value: "center" };
  }
  const parsed = parseLengthValue(value);
  if (parsed === null) return null;
  if (parsed.unit === "percent") return { kind: "percent", value: parsed.value };
  if (parsed.unit === "px" || parsed.unit === "unitless") {
    return { kind: "px", value: parsed.value };
  }
  return null;
}

function resolveOrigin(
  raw: string,
  box: BoundingBox,
): { readonly x: number; readonly y: number } | null {
  const tokens = raw.trim().split(/\s+/);
  if (tokens.length === 0 || tokens.length > 2) return null;
  let xToken = tokens[0]!;
  let yToken = tokens[1] ?? "center";
  if (tokens.length === 1 && ["top", "bottom"].includes(tokens[0]!.toLowerCase())) {
    yToken = tokens[0]!;
    xToken = "center";
  }
  const xComponent = parseOriginComponent(xToken);
  const yComponent = parseOriginComponent(yToken);
  if (xComponent === null || yComponent === null) return null;
  const resolveAxis = (component: OriginComponent, base: number, size: number): number => {
    if (component.kind === "percent") return base + (Number(component.value) / 100) * size;
    if (component.kind === "px") return Number(component.value);
    return base + size / 2;
  };
  if (!box.known && (xComponent.kind === "percent" || yComponent.kind === "percent")) {
    return null;
  }
  return {
    x: resolveAxis(xComponent, box.x, box.width),
    y: resolveAxis(yComponent, box.y, box.height),
  };
}

/* ------------------------------------------------------------ defs parsing */

const GRADIENT_UNITS_ATTR: Readonly<Record<string, "objectBoundingBox" | "userSpaceOnUse">> = {
  userspaceonuse: "userSpaceOnUse",
  objectboundingbox: "objectBoundingBox",
};

function parseGradientCoordinate(
  raw: string | undefined,
  fallback: number,
  userSpace: boolean,
  ctx: CompilerContext,
  path: string,
): number {
  if (raw === undefined) return fallback;
  const parsed = parseLengthValue(raw);
  if (parsed === null) {
    pushGap(ctx, {
      code: "svg-gradient-coordinate-unsupported",
      feature: raw,
      message: "gradient coordinate is not a number or percentage",
      path,
    });
    return fallback;
  }
  if (parsed.unit === "percent") {
    if (userSpace) {
      pushGap(ctx, {
        code: "svg-gradient-coordinate-unsupported",
        feature: raw,
        message: "percentage coordinates require objectBoundingBox units",
        path,
      });
      return fallback;
    }
    return parsed.value / 100;
  }
  return parsed.value;
}

function parseGradientDef(element: RawElement, id: string, ctx: CompilerContext): VectorDef | null {
  const kind = element.tag === "radialgradient" ? "radialGradient" : "linearGradient";
  const units =
    GRADIENT_UNITS_ATTR[(element.attrs["gradientunits"] ?? "").toLowerCase()] ??
    "objectBoundingBox";
  const userSpace = units === "userSpaceOnUse";
  const stops: VectorGradientStop[] = [];
  for (const child of element.children) {
    if (child.tag !== "stop") continue;
    const offsetRaw = child.attrs["offset"] ?? "0";
    const offsetParsed = parseLengthValue(offsetRaw);
    let offset = 0;
    if (offsetParsed === null) {
      pushGap(ctx, {
        code: "svg-gradient-stop-unsupported",
        feature: `<stop offset="${offsetRaw}">`,
        message: "stop offset must be a number or percentage",
        path: `#${id}`,
      });
    } else if (offsetParsed.unit === "percent") {
      offset = offsetParsed.value / 100;
    } else {
      offset = offsetParsed.value;
    }
    const colorRaw = child.attrs["stop-color"] ?? "black";
    const color = parsePaint(colorRaw, ctx, `#${id} stop`) ?? "black";
    const opacityRaw = child.attrs["stop-opacity"];
    const opacity = opacityRaw === undefined ? undefined : (unitInterval(opacityRaw) ?? undefined);
    stops.push({
      offset: Math.max(0, Math.min(1, offset)),
      color,
      ...(opacity !== undefined ? { opacity } : {}),
    });
  }
  if (stops.length === 0) {
    pushGap(ctx, {
      code: "svg-gradient-empty",
      feature: `<${element.tag}>`,
      message: "gradient has no parsable <stop> children",
      path: `#${id}`,
    });
    return null;
  }
  if (kind === "linearGradient") {
    return {
      id,
      kind,
      units,
      x1: parseGradientCoordinate(element.attrs["x1"], 0, userSpace, ctx, `#${id}`),
      y1: parseGradientCoordinate(element.attrs["y1"], 0, userSpace, ctx, `#${id}`),
      x2: parseGradientCoordinate(element.attrs["x2"], 1, userSpace, ctx, `#${id}`),
      y2: parseGradientCoordinate(element.attrs["y2"], 0, userSpace, ctx, `#${id}`),
      stops,
    };
  }
  return {
    id,
    kind,
    units,
    cx: parseGradientCoordinate(element.attrs["cx"], 0.5, userSpace, ctx, `#${id}`),
    cy: parseGradientCoordinate(element.attrs["cy"], 0.5, userSpace, ctx, `#${id}`),
    r: parseGradientCoordinate(element.attrs["r"], 0.5, userSpace, ctx, `#${id}`),
    stops,
  };
}

/* ------------------------------------------------------------ node parsing */

interface NodeMeta {
  readonly tag: string;
  readonly classes: readonly string[];
  inlineAnimation?: AnimationSpec;
  inlineOrigin?: string;
}

interface DraftNode {
  id: string;
  kind: VectorNodeKind;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rx?: number;
  ry?: number;
  cx?: number;
  cy?: number;
  r?: number;
  d?: string;
  points?: string;
  text?: string;
  fontSize?: number;
  fontWeight?: number;
  textAnchor?: "start" | "middle" | "end";
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  strokeLinecap?: "butt" | "round" | "square";
  strokeLinejoin?: "miter" | "round" | "bevel";
  strokeDasharray?: string;
  strokeDashoffset?: number;
  fillRule?: "nonzero" | "evenodd";
  pathLength?: number;
  clipPath?: string;
  mask?: string;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  href?: string;
  staticTransform?: string;
  opacity?: number;
  animate?: VectorNodeAnimation;
  children?: VectorSceneNode[];
}

const KNOWN_NODE_ATTRS: ReadonlySet<string> = new Set([
  "id",
  "class",
  "style",
  "d",
  "points",
  "x",
  "y",
  "width",
  "height",
  "rx",
  "ry",
  "cx",
  "cy",
  "r",
  "x1",
  "y1",
  "x2",
  "y2",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "stroke-dashoffset",
  "opacity",
  "fill-rule",
  "transform",
  "href",
  "xlink:href",
  "font-size",
  "font-weight",
  "text-anchor",
  "pathlength",
  "clip-path",
  "mask",
]);

const IGNORED_ATTR_PREFIXES = ["xmlns", "xml:", "aria-", "data-", "role", "focusable"];

function readNumberAttr(
  attrs: Record<string, string>,
  key: string,
  ctx: CompilerContext,
  path: string,
): number | undefined {
  const raw = attrs[key];
  if (raw === undefined) return undefined;
  const resolved = resolveVars(raw, ctx, path);
  const parsed = parseLengthValue(resolved);
  if (parsed === null || parsed.unit === "percent") {
    if (parsed !== null && parsed.unit === "percent") {
      pushGap(ctx, {
        code: "svg-percentage-attribute-unsupported",
        feature: `${key}="${raw}"`,
        message: "percentage geometry attributes are not resolvable without a layout engine",
        path,
      });
    } else {
      pushGap(ctx, {
        code: "svg-attribute-value-unsupported",
        feature: `${key}="${raw}"`,
        message: "attribute value is not a finite number",
        path,
      });
    }
    return undefined;
  }
  return parsed.value;
}

function readAngleAnchor(
  attrs: Record<string, string>,
  key: string,
  allowed: readonly string[],
): string | undefined {
  const raw = attrs[key];
  if (raw === undefined) return undefined;
  return allowed.includes(raw) ? raw : undefined;
}

function handleUnsupportedTag(element: RawElement, ctx: CompilerContext, path: string): void {
  const tag = element.tag;
  if (tag === "filter") {
    const canonicalPrimitive: Readonly<Record<string, string>> = {
      feturbulence: "feTurbulence",
      fegaussianblur: "feGaussianBlur",
      fedisplacementmap: "feDisplacementMap",
      fecolormatrix: "feColorMatrix",
      feblend: "feBlend",
      fecomposite: "feComposite",
    };
    const primitives = element.children
      .map((child) => `<${canonicalPrimitive[child.tag] ?? child.tag}>`)
      .join(" ");
    pushGap(ctx, {
      code: "svg-filter-unsupported",
      feature: `<filter> ${primitives}`.trim(),
      message:
        "SVG filters (feTurbulence/feGaussianBlur/...) are not executable by the pure-data renderer; the compiler refuses to substitute generic motion.",
      path,
    });
    return;
  }
  if (tag === "animatetransform" || tag === "animatemotion" || tag === "animate" || tag === "set") {
    pushGap(ctx, {
      code: "svg-smil-unsupported",
      feature: `<${tag}>`,
      message:
        "SMIL animation elements are not executed; author the motion as CSS @keyframes so it can be compiled to deterministic tracks.",
      path,
    });
    return;
  }
  if (tag === "polyline" || tag === "marker" || tag === "pattern" || tag === "symbol") {
    pushGap(ctx, {
      code: "svg-element-unsupported",
      feature: `<${tag}>`,
      message: `the <${tag}> element is not part of the closed vector scene schema`,
      path,
    });
    return;
  }
  pushGap(ctx, {
    code: "svg-element-unsupported",
    feature: `<${tag}>`,
    message: `unsupported SVG element <${tag}>`,
    path,
  });
}

function checkUnknownAttrs(element: RawElement, ctx: CompilerContext, path: string): void {
  for (const key of Object.keys(element.attrs)) {
    if (KNOWN_NODE_ATTRS.has(key)) continue;
    if (IGNORED_ATTR_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    pushGap(ctx, {
      code: "svg-attribute-unsupported",
      feature: `${key}="${element.attrs[key]}"`,
      message: "attribute is not executed by the vector compiler",
      path,
    });
  }
}

function applyInlineStyle(
  attrs: Record<string, string>,
  ctx: CompilerContext,
  path: string,
  meta: NodeMeta,
): void {
  const style = attrs["style"];
  if (style === undefined) return;
  const declarations = parseDeclarations(style);
  for (const [prop, value] of Object.entries(declarations)) {
    if (prop === "animation") {
      const spec = parseAnimationShorthand(value, ctx, path);
      if (spec !== null) meta.inlineAnimation = spec;
    } else if (prop === "transform-origin") {
      meta.inlineOrigin = value;
    } else if (PRESENTATION_PROPS.has(prop)) {
      attrs[prop] = value;
    } else if (prop.startsWith("--")) {
      pushGap(ctx, {
        code: "css-custom-property-scope-unsupported",
        feature: prop,
        message: "custom properties are only resolved from :root",
        path,
      });
    } else {
      pushGap(ctx, {
        code: "css-property-unsupported",
        feature: `style ${prop}: ${value}`,
        message: "inline CSS property is not executed by the vector compiler",
        path,
      });
    }
  }
}

function compileNode(
  element: RawElement,
  ctx: CompilerContext,
  nodeMeta: WeakMap<object, NodeMeta>,
  seq: { value: number },
  defsById: ReadonlyMap<string, VectorDef>,
): VectorSceneNode | null {
  const tag = element.tag;
  const kindByTag: Readonly<Record<string, VectorNodeKind>> = {
    g: "group",
    a: "group",
    symbol: "group",
    rect: "rect",
    circle: "circle",
    ellipse: "ellipse",
    path: "path",
    polygon: "polygon",
    text: "text",
    line: "line",
    use: "use",
  };
  const kind = kindByTag[tag];
  if (kind === undefined) {
    handleUnsupportedTag(element, ctx, element.attrs["id"] ?? tag);
    return null;
  }
  ctx.stats.nodesExpected += 1;
  const attrs = { ...element.attrs };
  const id =
    attrs["id"] !== undefined && attrs["id"].trim().length > 0
      ? attrs["id"].trim()
      : `${tag}-${seq.value++}`;
  const meta: NodeMeta = {
    tag,
    classes: (attrs["class"] ?? "").split(/\s+/).filter((entry) => entry.length > 0),
  };
  checkUnknownAttrs(element, ctx, id);
  applyInlineStyle(attrs, ctx, id, meta);

  const draft: DraftNode = { id, kind };
  const numericKeys: readonly [string, keyof DraftNode][] = [
    ["x", "x"],
    ["y", "y"],
    ["width", "width"],
    ["height", "height"],
    ["rx", "rx"],
    ["ry", "ry"],
    ["cx", "cx"],
    ["cy", "cy"],
    ["r", "r"],
    ["x1", "x1"],
    ["y1", "y1"],
    ["x2", "x2"],
    ["y2", "y2"],
    ["font-size", "fontSize"],
    ["font-weight", "fontWeight"],
    ["stroke-width", "strokeWidth"],
    ["stroke-dashoffset", "strokeDashoffset"],
    ["opacity", "opacity"],
    ["pathlength", "pathLength"],
  ];
  for (const [attrKey, field] of numericKeys) {
    const value = readNumberAttr(attrs, attrKey, ctx, id);
    if (value !== undefined) {
      (draft as unknown as Record<string, unknown>)[field] = value;
    }
  }

  if (attrs["d"] !== undefined) {
    const resolved = resolveVars(attrs["d"], ctx, `${id}.d`).trim();
    if (
      resolved.length > 0 &&
      resolved.length <= 8000 &&
      /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+-]+$/.test(resolved)
    ) {
      draft.d = resolved;
    } else {
      pushGap(ctx, {
        code: "svg-path-data-unsupported",
        feature: attrs["d"],
        message: "path data contains disallowed characters",
        path: `${id}.d`,
      });
    }
  }
  if (attrs["points"] !== undefined) {
    const resolved = resolveVars(attrs["points"], ctx, `${id}.points`).trim();
    if (/^[0-9.,\s+-]+$/.test(resolved)) {
      draft.points = resolved;
    } else {
      pushGap(ctx, {
        code: "svg-points-unsupported",
        feature: attrs["points"],
        message: "polygon points contain disallowed characters",
        path: `${id}.points`,
      });
    }
  }

  const fill = parsePaint(attrs["fill"], ctx, `${id}.fill`);
  if (fill !== undefined) draft.fill = fill;
  const stroke = parsePaint(attrs["stroke"], ctx, `${id}.stroke`);
  if (stroke !== undefined) draft.stroke = stroke;
  const dasharray = attrs["stroke-dasharray"];
  if (dasharray !== undefined) {
    const resolved = resolveVars(dasharray, ctx, `${id}.strokeDasharray`).trim();
    if (/^(?:none|[0-9]*\.?[0-9]+(?:px)?(?:[,\s]+[0-9]*\.?[0-9]+(?:px)?)*)$/.test(resolved)) {
      draft.strokeDasharray = resolved;
    } else {
      pushGap(ctx, {
        code: "svg-stroke-dasharray-unsupported",
        feature: resolved,
        message: "stroke-dasharray must be numbers/px separated by commas or spaces",
        path: `${id}.strokeDasharray`,
      });
    }
  }
  const linejoin = readAngleAnchor(attrs, "stroke-linejoin", ["miter", "round", "bevel"]);
  if (linejoin !== undefined) draft.strokeLinejoin = linejoin as "miter" | "round" | "bevel";
  const linecap = readAngleAnchor(attrs, "stroke-linecap", ["butt", "round", "square"]);
  if (linecap !== undefined) draft.strokeLinecap = linecap as "butt" | "round" | "square";
  const fillRule = readAngleAnchor(attrs, "fill-rule", ["nonzero", "evenodd"]);
  if (fillRule !== undefined) draft.fillRule = fillRule as "nonzero" | "evenodd";
  const textAnchor = readAngleAnchor(attrs, "text-anchor", ["start", "middle", "end"]);
  if (textAnchor !== undefined) draft.textAnchor = textAnchor as "start" | "middle" | "end";
  const clipPath = attrs["clip-path"];
  if (clipPath !== undefined) {
    const resolved = resolveVars(clipPath, ctx, `${id}.clipPath`).trim();
    if (/^(?:url\(\s*#[A-Za-z0-9_.:-]+\s*\)|#[A-Za-z0-9_.:-]+)$/.test(resolved)) {
      draft.clipPath = resolved;
    } else {
      pushGap(ctx, {
        code: "svg-clip-path-unsupported",
        feature: resolved,
        message: "clip-path must be a local url(#id) reference",
        path: `${id}.clipPath`,
      });
    }
  }
  const mask = attrs["mask"];
  if (mask !== undefined) {
    const resolved = resolveVars(mask, ctx, `${id}.mask`).trim();
    if (/^(?:url\(\s*#[A-Za-z0-9_.:-]+\s*\)|#[A-Za-z0-9_.:-]+)$/.test(resolved)) {
      draft.mask = resolved;
    } else {
      pushGap(ctx, {
        code: "svg-mask-unsupported",
        feature: resolved,
        message: "mask must be a local url(#id) reference",
        path: `${id}.mask`,
      });
    }
  }
  const href = attrs["href"] ?? attrs["xlink:href"];
  if (href !== undefined) {
    const resolved = resolveVars(href, ctx, `${id}.href`).trim();
    if (/^#[A-Za-z0-9_.:-]+$/.test(resolved)) {
      draft.href = resolved;
    } else {
      pushGap(ctx, {
        code: "svg-use-href-unsupported",
        feature: resolved,
        message: "use href must be a local #id reference",
        path: `${id}.href`,
      });
    }
  }
  const transform = attrs["transform"];
  if (transform !== undefined) {
    const resolved = resolveVars(transform, ctx, `${id}.transform`).trim();
    if (SAFE_TRANSFORM_RE.test(resolved)) {
      draft.staticTransform = resolved;
    } else {
      pushGap(ctx, {
        code: "svg-transform-unsupported",
        feature: resolved,
        message: "static transform is not a safe SVG transform list",
        path: `${id}.transform`,
      });
    }
  }
  if (kind === "text") {
    const text = element.text.replace(/\s+/g, " ").trim();
    if (text.length > 0) draft.text = text;
  }
  if (kind === "group") {
    const children: VectorSceneNode[] = [];
    for (const child of element.children) {
      if (child.tag === "title" || child.tag === "desc" || child.tag === "metadata") continue;
      const compiled = compileNode(child, ctx, nodeMeta, seq, defsById);
      if (compiled !== null) children.push(compiled);
    }
    if (children.length > 0) draft.children = children;
  } else if (element.children.length > 0) {
    for (const child of element.children) {
      if (child.tag === "title" || child.tag === "desc" || child.tag === "metadata") continue;
      if (!VOID_TAGS.has(child.tag)) {
        handleUnsupportedTag(child, ctx, child.attrs["id"] ?? `${id}/${child.tag}`);
      }
    }
  }
  const node = draft as unknown as VectorSceneNode;
  recordAuthoredFidelity(attrs, draft, ctx.stats);
  ctx.stats.nodesCompiled += 1;
  nodeMeta.set(node, meta);
  return node;
}

const PAINT_ATTR_FIELDS: Readonly<Record<string, keyof DraftNode>> = {
  fill: "fill",
  stroke: "stroke",
  "stroke-width": "strokeWidth",
  "stroke-linecap": "strokeLinecap",
  "stroke-linejoin": "strokeLinejoin",
  "stroke-dasharray": "strokeDasharray",
  "stroke-dashoffset": "strokeDashoffset",
  opacity: "opacity",
  "fill-rule": "fillRule",
  pathlength: "pathLength",
};

/** Record authored paint/stroke/static-transform fidelity counters. */
function recordAuthoredFidelity(
  attrs: Record<string, string>,
  draft: DraftNode,
  stats: CompilerStats,
): void {
  for (const [attrKey, field] of Object.entries(PAINT_ATTR_FIELDS)) {
    if (attrs[attrKey] === undefined) continue;
    stats.paintExpected += 1;
    if ((draft as unknown as Record<string, unknown>)[field] !== undefined) {
      stats.paintCompiled += 1;
    }
  }
  if (attrs["transform"] !== undefined) {
    stats.staticTransformsExpected += 1;
    if (draft.staticTransform !== undefined) stats.staticTransformsCompiled += 1;
  }
}

function compileDefs(
  defsElement: RawElement,
  ctx: CompilerContext,
  nodeMeta: WeakMap<object, NodeMeta>,
  seq: { value: number },
  defsById: Map<string, VectorDef>,
): VectorDef[] {
  const defs: VectorDef[] = [];
  for (const child of defsElement.children) {
    const id = (child.attrs["id"] ?? "").trim();
    if (child.tag === "title" || child.tag === "desc" || child.tag === "metadata") continue;
    ctx.stats.defsExpected += 1;
    if (id.length === 0) {
      pushGap(ctx, {
        code: "svg-def-id-missing",
        feature: `<${child.tag}>`,
        message: "defs entries require an id so <use> and url(#...) can reference them",
      });
      continue;
    }
    if (child.tag === "lineargradient" || child.tag === "radialgradient") {
      const def = parseGradientDef(child, id, ctx);
      if (def !== null) {
        defs.push(def);
        defsById.set(id, def);
        ctx.stats.defsCompiled += 1;
      }
      continue;
    }
    if (child.tag === "clippath" || child.tag === "mask") {
      const children: VectorSceneNode[] = [];
      for (const grandchild of child.children) {
        if (grandchild.tag === "title" || grandchild.tag === "desc") continue;
        const compiled = compileNode(grandchild, ctx, nodeMeta, seq, defsById);
        if (compiled !== null) children.push(compiled);
      }
      if (children.length === 0) {
        pushGap(ctx, {
          code: "svg-def-empty",
          feature: `<${child.tag} id="${id}">`,
          message: "clipPath/mask def has no executable child geometry",
          path: `#${id}`,
        });
        continue;
      }
      const def: VectorDef = {
        id,
        kind: child.tag === "clippath" ? "clipPath" : "mask",
        children,
      };
      defs.push(def);
      defsById.set(id, def);
      ctx.stats.defsCompiled += 1;
      continue;
    }
    const reusable = compileNode(child, ctx, nodeMeta, seq, defsById);
    if (reusable === null) continue;
    const def: VectorDef = { id, kind: "node", node: reusable };
    defs.push(def);
    defsById.set(id, def);
    ctx.stats.defsCompiled += 1;
  }
  return defs;
}

/* ------------------------------------------------------------ CSS application */

function applyCssToNode(
  node: VectorSceneNode,
  meta: NodeMeta,
  ctx: CompilerContext,
  nodeMeta: WeakMap<object, NodeMeta>,
  defsById: ReadonlyMap<string, VectorDef>,
  animationsById: Record<string, VectorNodeAnimation>,
): void {
  const matched: CssRule[] = [];
  const pushMatch = (key: string | undefined): void => {
    if (key === undefined) return;
    const rule = ctx.rules.get(key);
    if (rule !== undefined) matched.push(rule);
  };
  pushMatch("*");
  pushMatch(meta.tag);
  for (const className of meta.classes) pushMatch(`.${className}`);
  pushMatch(`#${node.id}`);

  let animation: AnimationSpec | undefined;
  let origin: string | undefined;
  for (const rule of matched) {
    for (const [prop, raw] of Object.entries(rule.paint)) {
      applyPaintProperty(node, prop, raw, ctx);
    }
    if (rule.animation !== undefined) {
      animation = rule.animation;
    }
    if (rule.transformOrigin !== undefined) origin = rule.transformOrigin;
  }
  // Inline declarations have the highest CSS precedence.
  if (meta.inlineAnimation !== undefined) animation = meta.inlineAnimation;
  if (meta.inlineOrigin !== undefined) origin = meta.inlineOrigin;
  if (animation !== undefined) {
    const resolvedOrigin = origin ?? animation.transformOrigin;
    const compiled = compileAnimationForNode(node, animation, ctx, defsById, resolvedOrigin);
    if (compiled !== undefined) {
      (node as { animate?: VectorNodeAnimation }).animate = compiled;
      animationsById[node.id] = compiled;
    }
  }
  for (const child of node.children ?? []) {
    const childMeta = nodeMeta.get(child);
    if (childMeta !== undefined) {
      applyCssToNode(child, childMeta, ctx, nodeMeta, defsById, animationsById);
    }
  }
}

function applyPaintProperty(
  node: VectorSceneNode,
  prop: string,
  raw: string,
  ctx: CompilerContext,
): void {
  const target = node as unknown as Record<string, unknown>;
  const path = `${node.id}.${prop}`;
  switch (prop) {
    case "fill": {
      const value = parsePaint(raw, ctx, path);
      if (value !== undefined) {
        target["fill"] = value;
        ctx.stats.paintExpected += 1;
        ctx.stats.paintCompiled += 1;
      }
      return;
    }
    case "stroke": {
      const value = parsePaint(raw, ctx, path);
      if (value !== undefined) {
        target["stroke"] = value;
        ctx.stats.paintExpected += 1;
        ctx.stats.paintCompiled += 1;
      }
      return;
    }
    case "stroke-width":
    case "stroke-dashoffset":
    case "opacity": {
      const parsed = parseLengthValue(resolveVars(raw, ctx, path));
      if (parsed !== null) {
        const field =
          prop === "stroke-width"
            ? "strokeWidth"
            : prop === "stroke-dashoffset"
              ? "strokeDashoffset"
              : "opacity";
        target[field] = parsed.value;
        ctx.stats.paintExpected += 1;
        ctx.stats.paintCompiled += 1;
      }
      return;
    }
    case "stroke-linecap":
    case "stroke-linejoin":
    case "fill-rule": {
      const value = resolveVars(raw, ctx, path).trim();
      const accepted =
        prop === "stroke-linecap"
          ? ["butt", "round", "square"]
          : prop === "stroke-linejoin"
            ? ["miter", "round", "bevel"]
            : ["nonzero", "evenodd"];
      if (accepted.includes(value)) {
        const field =
          prop === "stroke-linecap"
            ? "strokeLinecap"
            : prop === "stroke-linejoin"
              ? "strokeLinejoin"
              : "fillRule";
        target[field] = value;
        ctx.stats.paintExpected += 1;
        ctx.stats.paintCompiled += 1;
      }
      return;
    }
    case "stroke-dasharray": {
      const value = resolveVars(raw, ctx, path).trim();
      if (/^(?:none|[0-9]*\.?[0-9]+(?:px)?(?:[,\s]+[0-9]*\.?[0-9]+(?:px)?)*)$/.test(value)) {
        target["strokeDasharray"] = value;
        ctx.stats.paintExpected += 1;
        ctx.stats.paintCompiled += 1;
      }
      return;
    }
    default:
      return;
  }
}

interface KeyframeValues {
  readonly frame: number;
  readonly transform: TransformValues;
  readonly hasTransform: boolean;
  readonly opacity?: number;
  readonly strokeDashoffset?: number;
}

function compileAnimationForNode(
  node: VectorSceneNode,
  spec: AnimationSpec,
  ctx: CompilerContext,
  defsById: ReadonlyMap<string, VectorDef>,
  origin: string | undefined,
): VectorNodeAnimation | undefined {
  ctx.stats.animationsExpected += 1;
  const stops = ctx.keyframes.get(spec.name);
  if (stops === undefined || stops.length === 0) {
    pushGap(ctx, {
      code: "css-keyframe-missing",
      feature: `@keyframes ${spec.name}`,
      message: "animation references a keyframes rule that is not defined",
      path: node.id,
    });
    return undefined;
  }
  const durationFrames = Math.max(1, Math.round((spec.durationMs / 1000) * ctx.fps));
  const values: KeyframeValues[] = [];
  for (const stop of stops) {
    const frame = Math.round((stop.percent / 100) * durationFrames);
    let transform = { ...IDENTITY_TRANSFORM };
    let hasTransform = false;
    let opacity: number | undefined;
    let strokeDashoffset: number | undefined;
    for (const [prop, raw] of Object.entries(stop.declarations)) {
      if (prop === "transform") {
        const resolved = resolveVars(raw, ctx, `${node.id}@${stop.percent}%`);
        const parsed = parseTransformFunctions(resolved, ctx, `${node.id}@${stop.percent}%`);
        if (parsed === null) {
          pushGap(ctx, {
            code: "css-keyframe-transform-unsupported",
            feature: `transform: ${raw}`,
            message: "keyframe transform cannot be executed losslessly",
            path: node.id,
          });
        } else {
          transform = parsed;
          hasTransform = true;
        }
      } else if (prop === "opacity") {
        const parsed = parseLengthValue(resolveVars(raw, ctx, node.id));
        if (parsed !== null)
          opacity = parsed.unit === "percent" ? parsed.value / 100 : parsed.value;
      } else if (prop === "stroke-dashoffset") {
        const parsed = parseLengthValue(resolveVars(raw, ctx, node.id));
        if (parsed !== null && (parsed.unit === "px" || parsed.unit === "unitless")) {
          strokeDashoffset = parsed.value;
        }
      } else if (prop === "animation" || prop === "animation-timing-function") {
        // Handled by the animation spec.
      } else if (prop === "transform-origin") {
        pushGap(ctx, {
          code: "css-keyframe-transform-origin-unsupported",
          feature: `transform-origin: ${raw}`,
          message: "per-keyframe transform-origin is not supported",
          path: node.id,
        });
      } else if (PRESENTATION_PROPS.has(prop) || prop === "stroke-dasharray") {
        pushGap(ctx, {
          code: "css-keyframe-property-unsupported",
          feature: `${prop}: ${raw}`,
          message: "animating this property is not supported by the deterministic track model",
          path: node.id,
        });
      } else {
        pushGap(ctx, {
          code: "css-keyframe-property-unsupported",
          feature: `${prop}: ${raw}`,
          message: "keyframe property is not executed by the vector compiler",
          path: node.id,
        });
      }
    }
    values.push({
      frame,
      transform,
      hasTransform,
      ...(opacity !== undefined ? { opacity } : {}),
      ...(strokeDashoffset !== undefined ? { strokeDashoffset } : {}),
    });
  }

  const ease = spec.timing;
  const buildTrack = (
    pick: (value: KeyframeValues) => number,
    presence: (value: KeyframeValues) => boolean,
  ): readonly VectorKeyframe[] | undefined => {
    const relevant = values.filter(presence);
    if (relevant.length === 0) return undefined;
    const keyframes: VectorKeyframe[] = [];
    // Iterate only the stops that actually declare this property. A partial
    // `@keyframes` (e.g. `50% { opacity: 1 }` inside a translate track) must
    // not inject an identity `(0, 0)` transform stop at that frame.
    for (const value of relevant) {
      const frame = value.frame;
      const existing = keyframes.find((entry) => entry.frame === frame);
      if (existing !== undefined) continue;
      keyframes.push({ frame, value: roundTo(pick(value), 4), ease });
    }
    keyframes.sort((left, right) => left.frame - right.frame);
    return keyframes.slice(0, MAX_KEYFRAMES_PER_TRACK);
  };

  const anyTransform = values.some((value) => value.hasTransform);
  const anim: {
    tx?: readonly VectorKeyframe[];
    ty?: readonly VectorKeyframe[];
    rotateDeg?: readonly VectorKeyframe[];
    scaleX?: readonly VectorKeyframe[];
    scaleY?: readonly VectorKeyframe[];
    opacity?: readonly VectorKeyframe[];
    strokeDashoffset?: readonly VectorKeyframe[];
    pivotX?: number;
    pivotY?: number;
    loopFrames?: number;
    delayFrames?: number;
    direction?: VectorAnimationDirection;
  } = {};
  if (anyTransform) {
    const tracks: readonly [keyof typeof anim, (value: KeyframeValues) => number][] = [
      ["tx", (value) => value.transform.tx],
      ["ty", (value) => value.transform.ty],
      ["rotateDeg", (value) => value.transform.rotateDeg],
      ["scaleX", (value) => value.transform.scaleX],
      ["scaleY", (value) => value.transform.scaleY],
    ];
    for (const [key, pick] of tracks) {
      const track = buildTrack(pick, (value) => value.hasTransform);
      if (track !== undefined) (anim as unknown as Record<string, unknown>)[key] = track;
    }
  }
  const opacityTrack = buildTrack(
    (value) => value.opacity ?? node.opacity ?? 1,
    (value) => value.opacity !== undefined,
  );
  if (opacityTrack !== undefined) anim.opacity = opacityTrack;
  const dashTrack = buildTrack(
    (value) => value.strokeDashoffset ?? node.strokeDashoffset ?? 0,
    (value) => value.strokeDashoffset !== undefined,
  );
  if (dashTrack !== undefined) anim.strokeDashoffset = dashTrack;

  if (origin !== undefined) {
    const box = measureNodeBBox(node, defsById);
    const resolved = resolveOrigin(origin, box);
    if (resolved === null) {
      pushGap(ctx, {
        code: "css-transform-origin-unsupported",
        feature: `transform-origin: ${origin}`,
        message:
          "transform-origin cannot be resolved against this node's bounding box (use px or a measurable shape)",
        path: node.id,
      });
    } else {
      anim.pivotX = roundTo(resolved.x, 4);
      anim.pivotY = roundTo(resolved.y, 4);
    }
  }

  ctx.stats.timingSignalsExpected += 1;
  if (spec.delayMs > 0) ctx.stats.timingSignalsExpected += 1;
  if (spec.iterationCount === "infinite" || spec.iterationCount !== 1) {
    ctx.stats.timingSignalsExpected += 1;
  }
  if (spec.direction !== "normal") ctx.stats.timingSignalsExpected += 1;

  if (spec.delayMs > 0) {
    anim.delayFrames = Math.round((spec.delayMs / 1000) * ctx.fps);
    ctx.stats.timingSignalsEncoded += 1;
  }
  if (spec.iterationCount === "infinite") {
    anim.loopFrames = durationFrames;
    ctx.stats.timingSignalsEncoded += 1;
  } else if (spec.iterationCount !== 1) {
    pushGap(ctx, {
      code: "css-iteration-count-unsupported",
      feature: `animation-iteration-count: ${spec.iterationCount}`,
      message:
        "finite multi-iteration counts are not representable; only 1 and infinite are lossless",
      path: node.id,
    });
    anim.loopFrames = durationFrames;
    ctx.stats.timingSignalsEncoded += 1;
  }
  if (spec.direction !== "normal") {
    anim.direction = spec.direction;
    ctx.stats.timingSignalsEncoded += 1;
  }
  ctx.stats.timingSignalsEncoded += 1; // easing

  if (
    anim.tx === undefined &&
    anim.ty === undefined &&
    anim.rotateDeg === undefined &&
    anim.scaleX === undefined &&
    anim.scaleY === undefined &&
    anim.opacity === undefined &&
    anim.strokeDashoffset === undefined
  ) {
    pushGap(ctx, {
      code: "css-keyframes-no-executable-property",
      feature: `@keyframes ${spec.name}`,
      message: "keyframes contain no executable transform/opacity/stroke-dashoffset values",
      path: node.id,
    });
    return undefined;
  }
  ctx.stats.animationsCompiled += 1;
  return anim;
}

/* ------------------------------------------------------------ main entry */

/**
 * Compile an authored animated SVG/CSS document into a validated
 * `VectorSceneData` plus a structured fidelity report.
 */
export function compileSvgAsset(
  svgSource: string,
  options: CompileSvgOptions = {},
): CompileSvgResult {
  const fps = options.fps ?? DEFAULT_FPS;
  const strippedTags: string[] = [];
  const gaps: CompilerCapabilityGap[] = [];
  const stats = emptyCompilerStats();

  // 1. Security strip, then lift the CSS (the compiler executes <style>, so it
  //    is not a "dangerous" element itself once scripts/handlers are gone).
  const withoutDanger = stripDangerous(svgSource, strippedTags, gaps);
  const styleChunks: string[] = [];
  const withoutStyles = withoutDanger.replace(
    /<style\b[^>]*>([\s\S]*?)<\/style>/gi,
    (_match, css: string) => {
      styleChunks.push(css);
      return "";
    },
  );
  const root = parseXml(withoutStyles);
  const svgElement = findFirst(root, "svg");
  const svgRoot: RawElement = svgElement ?? { tag: "svg", attrs: {}, children: [], text: "" };

  // 2. CSS variables + rules + keyframes.
  const vars = new Map<string, string>();
  const ctx: CompilerContext = {
    gaps,
    stats,
    vars,
    keyframes: new Map<string, KeyframeStop[]>(),
    rules: new Map<string, CssRule>(),
    fps,
  };
  const parsedCss = parseCssRules(styleChunks.join("\n"), ctx, vars);
  const context: CompilerContext = {
    ...ctx,
    vars,
    keyframes: parsedCss.keyframes,
    rules: parsedCss.rules,
  };

  // 3. viewBox.
  let viewBoxWidth = options.defaultWidth ?? 1280;
  let viewBoxHeight = options.defaultHeight ?? 720;
  const vb = svgRoot.attrs["viewbox"];
  if (vb !== undefined) {
    const nums = vb
      .split(/[\s,]+/)
      .map(Number)
      .filter((entry) => Number.isFinite(entry));
    if (nums.length === 4 && nums[2]! > 0 && nums[3]! > 0) {
      viewBoxWidth = nums[2]!;
      viewBoxHeight = nums[3]!;
    }
  } else {
    const width = svgRoot.attrs["width"];
    const height = svgRoot.attrs["height"];
    const parsedWidth = width === undefined ? null : parseLengthValue(width);
    const parsedHeight = height === undefined ? null : parseLengthValue(height);
    if (parsedWidth !== null && parsedWidth.value > 0) viewBoxWidth = parsedWidth.value;
    if (parsedHeight !== null && parsedHeight.value > 0) viewBoxHeight = parsedHeight.value;
  }

  // 4. Defs then rendered nodes.
  const nodeMeta = new WeakMap<object, NodeMeta>();
  const defsById = new Map<string, VectorDef>();
  const defs: VectorDef[] = [];
  const nodes: VectorSceneNode[] = [];
  const seq = { value: 1 };
  for (const child of svgRoot.children) {
    if (child.tag === "defs") {
      defs.push(...compileDefs(child, context, nodeMeta, seq, defsById));
      continue;
    }
    if (
      child.tag === "title" ||
      child.tag === "desc" ||
      child.tag === "metadata" ||
      child.tag === "style"
    ) {
      continue;
    }
    const node = compileNode(child, context, nodeMeta, seq, defsById);
    if (node !== null) {
      nodes.push(node);
    }
  }

  // 5. Apply CSS (paint/animation) across rendered nodes and def node subtrees.
  const animationsById: Record<string, VectorNodeAnimation> = {};
  for (const node of nodes) {
    const meta = nodeMeta.get(node);
    if (meta !== undefined) {
      applyCssToNode(node, meta, context, nodeMeta, defsById, animationsById);
    }
  }
  for (const def of defs) {
    if (def.kind === "node" && def.node !== undefined) {
      const meta = nodeMeta.get(def.node);
      if (meta !== undefined) {
        applyCssToNode(def.node, meta, context, nodeMeta, defsById, animationsById);
      }
    } else if (Array.isArray(def.children)) {
      for (const child of def.children) {
        const meta = nodeMeta.get(child);
        if (meta !== undefined) {
          applyCssToNode(child, meta, context, nodeMeta, defsById, animationsById);
        }
      }
    }
  }

  const scene: VectorSceneData = {
    viewBoxWidth,
    viewBoxHeight,
    ...(options.background !== undefined ? { background: options.background } : {}),
    ...(options.backgroundBottom !== undefined
      ? { backgroundBottom: options.backgroundBottom }
      : {}),
    ...(defs.length > 0 ? { defs } : {}),
    nodes,
  };

  const validation = validateVectorSceneData(scene);
  if (!validation.valid) {
    throw new Error(
      `Compiled vector scene failed closed-schema validation: ${validation.issues
        .map((issue) => `${issue.path}: ${issue.message}`)
        .join("; ")}`,
    );
  }

  const report = buildConversionFidelityReport({
    ...(options.assetId !== undefined ? { assetId: options.assetId } : {}),
    scene,
    capabilityGaps: gaps,
    stats,
    fps,
  });

  return {
    scene,
    capabilityGaps: Object.freeze([...gaps]),
    report,
    strippedTags: Object.freeze([...strippedTags]),
    animationsById: Object.freeze({ ...animationsById }),
  };
}
