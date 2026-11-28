// M6-01 — responsive multi-aspect grid & Brand Kit lock.
//
// Pure deterministic pixel-box resolution for semantic layout regions. No
// renderer, no DOM, no measurement of a live document: the same region/aspect
// pair always yields the same boxes, which is what lets a model author a macro
// once and preview it identically across 16:9, 9:16 and 1:1.
//
// Portrait (9:16) auto-stacks horizontal splits: a left/right split becomes
// top-40 / bottom-60 and the base font is scaled 1.25x for the narrower frame.

/** The three delivery aspect ratios this module resolves. */
export const ASPECT_RATIOS = ["16:9", "9:16", "1:1"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

/** Canonical pixel dimensions per aspect. */
export const ASPECT_DIMENSIONS: Readonly<Record<AspectRatio, { width: number; height: number }>> =
  Object.freeze({
    "16:9": Object.freeze({ width: 1920, height: 1080 }),
    "9:16": Object.freeze({ width: 1080, height: 1920 }),
    "1:1": Object.freeze({ width: 1080, height: 1080 }),
  });

/** Semantic regions a macro may name. */
export const SEMANTIC_REGIONS = [
  "full-stage",
  "left-half",
  "right-half",
  "left-45",
  "right-55",
  "top-header",
  "bottom-footer",
  "center-stage",
  "split-45-55",
] as const;
export type SemanticRegion = (typeof SEMANTIC_REGIONS)[number];

/** Split aliases accepted by {@link expandSplitLayout}. */
export const SPLIT_LAYOUT_ALIASES = [
  "split-45-55",
  "left-45",
  "right-55",
  "left-half",
  "right-half",
] as const;
export type SplitLayoutAlias = (typeof SPLIT_LAYOUT_ALIASES)[number];

/** An integer pixel box relative to the frame's top-left corner. */
export interface PixelBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** One resolved pane inside a region. */
export interface ResolvedRegionBox {
  /** Stable pane id (`full-stage`, `left`, `right`, `top`, `bottom`, ...). */
  readonly id: string;
  readonly box: PixelBox;
  /** Fraction of the primary axis (width for columns, height for stacked rows). */
  readonly ratio: number;
  /** Multiplier applied to the base font size for this pane. */
  readonly fontScale: number;
}

/** Result of {@link resolveResponsiveRegion}. */
export interface ResolvedResponsiveRegion {
  readonly region: SemanticRegion;
  readonly aspect: AspectRatio;
  /** Full frame width in pixels. */
  readonly width: number;
  /** Full frame height in pixels. */
  readonly height: number;
  readonly boxes: readonly ResolvedRegionBox[];
  /** Base font multiplier implied by the aspect (1 normally, 1.25 when stacked). */
  readonly fontScale: number;
  /** True when a horizontal split was auto-stacked for the portrait frame. */
  readonly stacked: boolean;
}

/** Options for {@link resolveResponsiveRegion} / {@link expandSplitLayout}. */
export interface ResponsiveRegionOptions {
  /** Uniform inset from the frame edge, in pixels; defaults to 0. */
  readonly paddingPx?: number;
  /** Disable portrait auto-stacking; defaults to true. */
  readonly stackSplitOnPortrait?: boolean;
  /** Top/bottom ratios used when stacking; defaults to `[0.4, 0.6]`. */
  readonly portraitSplitRatios?: readonly [number, number];
  /** Base font multiplier for stacked portrait panes; defaults to 1.25. */
  readonly portraitFontScale?: number;
  /** `top-header` height fraction; defaults to 0.2. */
  readonly headerRatio?: number;
  /** `bottom-footer` height fraction; defaults to 0.15. */
  readonly footerRatio?: number;
}

const HORIZONTAL_SPLIT_REGIONS: ReadonlySet<SemanticRegion> = new Set([
  "left-half",
  "right-half",
  "left-45",
  "right-55",
  "split-45-55",
]);
const LEFT_REGIONS: ReadonlySet<SemanticRegion> = new Set(["left-half", "left-45"]);
const RIGHT_REGIONS: ReadonlySet<SemanticRegion> = new Set(["right-half", "right-55"]);

function assertAspect(aspect: string): asserts aspect is AspectRatio {
  if (!(ASPECT_RATIOS as readonly string[]).includes(aspect)) {
    throw new RangeError(
      `unsupported aspect ${JSON.stringify(aspect)}; expected one of ${ASPECT_RATIOS.join(", ")}`,
    );
  }
}

function assertRegion(region: string): asserts region is SemanticRegion {
  if (!(SEMANTIC_REGIONS as readonly string[]).includes(region)) {
    throw new RangeError(
      `unsupported semantic region ${JSON.stringify(region)}; expected one of ${SEMANTIC_REGIONS.join(", ")}`,
    );
  }
}

function ratioValue(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0 || value >= 1) {
    throw new RangeError(`${name} must be a finite number in (0, 1)`);
  }
  return value;
}

/**
 * Resolve a semantic region into exact pixel boxes for `aspect`.
 *
 * @throws RangeError for an unknown aspect/region or invalid options.
 */
export function resolveResponsiveRegion(
  region: SemanticRegion,
  aspect: AspectRatio,
  options: ResponsiveRegionOptions = {},
): ResolvedResponsiveRegion {
  assertAspect(aspect);
  assertRegion(region);

  const dimensions = ASPECT_DIMENSIONS[aspect];
  const fullWidth = dimensions.width;
  const fullHeight = dimensions.height;

  const paddingPx = options.paddingPx ?? 0;
  if (!Number.isFinite(paddingPx) || paddingPx < 0) {
    throw new RangeError("paddingPx must be a finite number >= 0");
  }
  const contentX = paddingPx;
  const contentY = paddingPx;
  const contentWidth = fullWidth - paddingPx * 2;
  const contentHeight = fullHeight - paddingPx * 2;
  if (contentWidth <= 0 || contentHeight <= 0) {
    throw new RangeError("paddingPx leaves no drawable area");
  }

  const headerRatio = ratioValue(options.headerRatio ?? 0.2, "headerRatio");
  const footerRatio = ratioValue(options.footerRatio ?? 0.15, "footerRatio");

  const shouldStack =
    aspect === "9:16" &&
    options.stackSplitOnPortrait !== false &&
    HORIZONTAL_SPLIT_REGIONS.has(region);

  if (shouldStack) {
    const ratios = options.portraitSplitRatios ?? [0.4, 0.6];
    const topRatio = ratioValue(ratios[0], "portraitSplitRatios[0]");
    const bottomRatio = ratioValue(ratios[1], "portraitSplitRatios[1]");
    if (Math.abs(topRatio + bottomRatio - 1) > 1e-9) {
      throw new RangeError("portraitSplitRatios must sum to 1");
    }
    const portraitFontScale = options.portraitFontScale ?? 1.25;
    if (!Number.isFinite(portraitFontScale) || portraitFontScale <= 0) {
      throw new RangeError("portraitFontScale must be a finite number > 0");
    }

    const topHeight = Math.round(contentHeight * topRatio);
    const bottomHeight = contentHeight - topHeight;
    const topBox: PixelBox = {
      x: contentX,
      y: contentY,
      width: contentWidth,
      height: topHeight,
    };
    const bottomBox: PixelBox = {
      x: contentX,
      y: contentY + topHeight,
      width: contentWidth,
      height: bottomHeight,
    };
    const top: ResolvedRegionBox = {
      id: "top",
      box: topBox,
      ratio: topRatio,
      fontScale: portraitFontScale,
    };
    const bottom: ResolvedRegionBox = {
      id: "bottom",
      box: bottomBox,
      ratio: bottomRatio,
      fontScale: portraitFontScale,
    };

    const boxes =
      region === "split-45-55"
        ? [top, bottom]
        : LEFT_REGIONS.has(region)
          ? [top]
          : RIGHT_REGIONS.has(region)
            ? [bottom]
            : [top, bottom];

    return {
      region,
      aspect,
      width: fullWidth,
      height: fullHeight,
      boxes,
      fontScale: portraitFontScale,
      stacked: true,
    };
  }

  const single = (id: string, box: PixelBox, ratio: number): ResolvedResponsiveRegion => ({
    region,
    aspect,
    width: fullWidth,
    height: fullHeight,
    boxes: [{ id, box, ratio, fontScale: 1 }],
    fontScale: 1,
    stacked: false,
  });

  switch (region) {
    case "full-stage":
      return single(
        "full-stage",
        { x: contentX, y: contentY, width: contentWidth, height: contentHeight },
        1,
      );
    case "top-header": {
      const height = Math.round(contentHeight * headerRatio);
      return single(
        "top-header",
        { x: contentX, y: contentY, width: contentWidth, height },
        headerRatio,
      );
    }
    case "bottom-footer": {
      const height = Math.round(contentHeight * footerRatio);
      return single(
        "bottom-footer",
        { x: contentX, y: contentY + contentHeight - height, width: contentWidth, height },
        footerRatio,
      );
    }
    case "center-stage": {
      const width = Math.round(contentWidth * 0.6);
      const height = Math.round(contentHeight * 0.5);
      return single(
        "center-stage",
        {
          x: contentX + Math.round((contentWidth - width) / 2),
          y: contentY + Math.round((contentHeight - height) / 2),
          width,
          height,
        },
        (width * height) / (contentWidth * contentHeight),
      );
    }
    case "left-half":
    case "right-half": {
      const leftWidth = Math.round(contentWidth * 0.5);
      const rightWidth = contentWidth - leftWidth;
      if (region === "left-half") {
        return single(
          "left-half",
          { x: contentX, y: contentY, width: leftWidth, height: contentHeight },
          0.5,
        );
      }
      return single(
        "right-half",
        { x: contentX + leftWidth, y: contentY, width: rightWidth, height: contentHeight },
        0.5,
      );
    }
    case "left-45":
    case "right-55":
    case "split-45-55": {
      const leftWidth = Math.round(contentWidth * 0.45);
      const rightWidth = contentWidth - leftWidth;
      const left: ResolvedRegionBox = {
        id: "left",
        box: { x: contentX, y: contentY, width: leftWidth, height: contentHeight },
        ratio: leftWidth / contentWidth,
        fontScale: 1,
      };
      const right: ResolvedRegionBox = {
        id: "right",
        box: { x: contentX + leftWidth, y: contentY, width: rightWidth, height: contentHeight },
        ratio: rightWidth / contentWidth,
        fontScale: 1,
      };
      if (region === "left-45") return single(left.id, left.box, left.ratio);
      if (region === "right-55") return single(right.id, right.box, right.ratio);
      return {
        region,
        aspect,
        width: fullWidth,
        height: fullHeight,
        boxes: [left, right],
        fontScale: 1,
        stacked: false,
      };
    }
    default: {
      // Exhaustiveness guard: every SemanticRegion is handled above.
      const exhaustive: never = region;
      throw new RangeError(`unhandled region ${String(exhaustive)}`);
    }
  }
}

/**
 * Expand a split layout alias into its panes for `aspect`. Delegates to
 * {@link resolveResponsiveRegion}; `9:16` auto-stacks and scales fonts 1.25x.
 */
export function expandSplitLayout(
  layout: SplitLayoutAlias,
  aspect: AspectRatio,
  options: ResponsiveRegionOptions = {},
): ResolvedResponsiveRegion {
  if (!(SPLIT_LAYOUT_ALIASES as readonly string[]).includes(layout)) {
    throw new RangeError(
      `unsupported split layout ${JSON.stringify(layout)}; expected one of ${SPLIT_LAYOUT_ALIASES.join(", ")}`,
    );
  }
  return resolveResponsiveRegion(layout, aspect, options);
}

/* ------------------------------------------------------------------ Brand Kit */

/** A locked CJK/Latin font stack. */
export interface BrandFontStack {
  readonly cjk: readonly string[];
  readonly latin: readonly string[];
}

/** A locked brand palette + font stack. */
export interface BrandKitLock {
  readonly primaryColor: string;
  readonly accentColor: string;
  readonly backgroundColor: string;
  readonly fontStack: BrandFontStack;
}

export type BrandKitIssueCode =
  "MISSING_FIELD" | "UNKNOWN_KEY" | "INVALID_COLOR" | "EMPTY_FONT_STACK";

/** One closed-schema validation issue, addressed by JSON path. */
export interface BrandKitIssue {
  readonly path: string;
  readonly code: BrandKitIssueCode;
  readonly message: string;
}

export type BrandKitValidationResult =
  | { readonly ok: true; readonly value: BrandKitLock }
  | { readonly ok: false; readonly issues: readonly BrandKitIssue[] };

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/u;
const BRAND_KEYS = ["primaryColor", "accentColor", "backgroundColor", "fontStack"] as const;
const FONT_STACK_KEYS = ["cjk", "latin"] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkFontList(
  value: unknown,
  path: string,
  issues: BrandKitIssue[],
): readonly string[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    issues.push({
      path,
      code: "EMPTY_FONT_STACK",
      message: `${path} must be a non-empty array of font family names`,
    });
    return null;
  }
  const families: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string" || entry.trim().length === 0) {
      issues.push({
        path: `${path}[${index}]`,
        code: "MISSING_FIELD",
        message: `${path}[${index}] must be a non-empty string`,
      });
      return null;
    }
    families.push(entry);
  }
  return families;
}

/**
 * Validate a Brand Kit lock, fail-closed over a closed schema (unknown keys are
 * rejected at every level; colors must be `#rgb`/`#rrggbb`; both font stacks must
 * be non-empty). Pure: it returns issues instead of throwing.
 */
export function validateBrandKitLock(input: unknown): BrandKitValidationResult {
  const issues: BrandKitIssue[] = [];
  if (!isPlainObject(input)) {
    return {
      ok: false,
      issues: [
        {
          path: "$",
          code: "MISSING_FIELD",
          message: "brand kit must be an object",
        },
      ],
    };
  }

  for (const key of Object.keys(input)) {
    if (!(BRAND_KEYS as readonly string[]).includes(key)) {
      issues.push({
        path: key,
        code: "UNKNOWN_KEY",
        message: `unknown brand-kit key ${JSON.stringify(key)}`,
      });
    }
  }

  const color = (key: "primaryColor" | "accentColor" | "backgroundColor"): string | null => {
    const value = input[key];
    if (typeof value !== "string" || value.length === 0) {
      issues.push({
        path: key,
        code: "MISSING_FIELD",
        message: `${key} must be a non-empty string`,
      });
      return null;
    }
    if (!HEX_COLOR.test(value)) {
      issues.push({
        path: key,
        code: "INVALID_COLOR",
        message: `${key} must be a #rgb or #rrggbb hex color, got ${JSON.stringify(value)}`,
      });
      return null;
    }
    return value;
  };

  const primaryColor = color("primaryColor");
  const accentColor = color("accentColor");
  const backgroundColor = color("backgroundColor");

  const fontStackValue = input.fontStack;
  if (!isPlainObject(fontStackValue)) {
    issues.push({
      path: "fontStack",
      code: "MISSING_FIELD",
      message: "fontStack must be an object with `cjk` and `latin` arrays",
    });
  } else {
    for (const key of Object.keys(fontStackValue)) {
      if (!(FONT_STACK_KEYS as readonly string[]).includes(key)) {
        issues.push({
          path: `fontStack.${key}`,
          code: "UNKNOWN_KEY",
          message: `unknown fontStack key ${JSON.stringify(key)}`,
        });
      }
    }
  }

  const cjk = isPlainObject(fontStackValue)
    ? checkFontList(fontStackValue.cjk, "fontStack.cjk", issues)
    : null;
  const latin = isPlainObject(fontStackValue)
    ? checkFontList(fontStackValue.latin, "fontStack.latin", issues)
    : null;

  if (
    issues.length > 0 ||
    primaryColor === null ||
    accentColor === null ||
    backgroundColor === null ||
    cjk === null ||
    latin === null
  ) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    value: {
      primaryColor,
      accentColor,
      backgroundColor,
      fontStack: { cjk, latin },
    },
  };
}

/**
 * Assert that `input` is a valid {@link BrandKitLock}.
 *
 * @throws RangeError listing every validation issue when it is not.
 */
export function assertBrandKitLock(input: unknown): asserts input is BrandKitLock {
  const result = validateBrandKitLock(input);
  if (!result.ok) {
    const detail = result.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ");
    throw new RangeError(`invalid BrandKitLock: ${detail}`);
  }
}
