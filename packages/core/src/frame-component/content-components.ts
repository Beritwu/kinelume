// FP37-content-component-pack-v1 — the typed content-component contract.
//
// Six visual content classes become typed, frame-pure Remotion components the
// model parameterizes and never authors (node document §6; FP38 evidence). This
// module fixes the CLOSED set of content component ids, the typed, DOM-free prop
// shape of each, the fixed vocabularies (code languages, chart types) and the
// bounded caps, plus a pure, structural parameter validator.
//
// It is renderer-free and dependency-free (ARCHITECTURE.md §9): `@motion/core`
// imports no concrete renderer package (no `react`), so the same parameter
// contract gates the model boundary AND is re-checked at render time by the
// component wrappers in `@motion/renderer-remotion`.
//
//   * NO CODE / HTML / PATH PARAMETER — a component never accepts code, HTML or a
//     filesystem path (I-1, I-2). The only asset reference is a `sha256:<hex>`
//     CAS content address (`ImagePlacementProps.assetHash`); a path or URL is
//     refused before render. A language id is a member of a FIXED list, never a
//     free string. Display *text* (code source, terminal output, labels) is data:
//     it is length-capped here and escaped by the renderer (I-6).
//   * PARAMETER DOMAIN — the schema reuses the FP08 optional/default/range
//     mechanism (`optional`, `default`, `minimum`, `maximum`, `enumValues`;
//     ACR-FACTORY-FP08-001 §6 item 4).
//   * FRAME PURITY — the host contract (`FrameComponent`, ./contract.ts) supplies
//     the virtual clock, seeded RNG and readiness gate; this module is pure data.

/** The content component ids FP37 registers inside the single composition host. */
export const CONTENT_COMPONENT_IDS = [
  "content.code",
  "content.terminal",
  "content.chart",
  "content.architecture",
  "content.image",
  "content.css3d",
] as const;

/** One member of {@link CONTENT_COMPONENT_IDS}. */
export type ContentComponentId = (typeof CONTENT_COMPONENT_IDS)[number];

/** The version of every FP37 component (part of the AI-09 target identity). */
export const CONTENT_COMPONENT_VERSION = "1";

/** A `content.<name>` component id is a flat dotted token: no separators/traversal. */
const CONTENT_COMPONENT_ID_PATTERN = /^content\.[a-z][a-z0-9-]*$/;

/** Runtime membership test for {@link ContentComponentId} (flat, no traversal). */
export function isContentComponentId(value: unknown): value is ContentComponentId {
  return (
    typeof value === "string" &&
    CONTENT_COMPONENT_ID_PATTERN.test(value) &&
    (CONTENT_COMPONENT_IDS as readonly string[]).includes(value)
  );
}

/* ------------------------------------------------------ fixed vocabularies */

/**
 * The FIXED set of language ids the code component may highlight.
 *
 * Drawn from the FP38 corrected programming-language and shell lists
 * (docs/construction/VM-FACTORY-001/FP38-FIX-01/fix01-class-definitions.md §2)
 * plus the data/markup languages the corpus fences use. A model supplies one of
 * these ids, never a free-form language string.
 */
export const CONTENT_CODE_LANGUAGES = [
  "python",
  "typescript",
  "javascript",
  "rust",
  "julia",
  "sql",
  "go",
  "java",
  "kotlin",
  "swift",
  "c",
  "cpp",
  "csharp",
  "ruby",
  "php",
  "scala",
  "r",
  "matlab",
  "lua",
  "haskell",
  "elixir",
  "dart",
  "zig",
  "bash",
  "powershell",
  "json",
  "yaml",
  "markdown",
  "diff",
  "text",
] as const;

/** One member of {@link CONTENT_CODE_LANGUAGES}. */
export type ContentCodeLanguage = (typeof CONTENT_CODE_LANGUAGES)[number];

/**
 * Decoupled visual skins for `content.code` and `content.terminal` so the same
 * deterministic code/terminal engine adapts seamlessly to every Style Pack
 * family (dark tech, Swiss editorial light, neobrutalist, archival paper,
 * Manim chalkboard, Apple terminal, or minimal borderless).
 */
export const CONTENT_CODE_SKINS = [
  "dark-2026",
  "apple-terminal-pro",
  "swiss-light",
  "neobrutalist",
  "archival-paper",
  "manim-board",
  "minimal",
] as const;

/** One member of {@link CONTENT_CODE_SKINS}. */
export type ContentCodeSkin = (typeof CONTENT_CODE_SKINS)[number];

/** The FIXED set of chart types the chart component may render. */
export const CONTENT_CHART_TYPES = ["bar", "line", "pie"] as const;

/** One member of {@link CONTENT_CHART_TYPES}. */
export type ContentChartType = (typeof CONTENT_CHART_TYPES)[number];

/** The FIXED set of image fit modes (CSS `object-fit`). */
export const CONTENT_IMAGE_FITS = ["cover", "contain", "fill"] as const;
export type ContentImageFit = (typeof CONTENT_IMAGE_FITS)[number];

/** The FIXED set of bounded image motions. */
export const CONTENT_IMAGE_MOTIONS = ["none", "pan", "kenburns"] as const;
export type ContentImageMotion = (typeof CONTENT_IMAGE_MOTIONS)[number];

/* ------------------------------------------------------------------ caps */

/** Longest admissible display text (code source, terminal output, labels). */
export const CONTENT_MAX_TEXT_LENGTH = 8000;
/** Longest single line of display text. */
export const CONTENT_MAX_LINE_LENGTH = 2000;
/** Largest number of terminal entries / chart series / nodes / edges / keyframes. */
export const CONTENT_MAX_TERMINAL_ENTRIES = 64;
export const CONTENT_MAX_SERIES = 8;
export const CONTENT_MAX_POINTS_PER_SERIES = 256;
export const CONTENT_MAX_NODES = 64;
export const CONTENT_MAX_EDGES = 128;
export const CONTENT_MAX_TRANSFORMS = 64;
/** Largest canvas dimension in pixels (a bounded output plane). */
export const CONTENT_MAX_DIMENSION = 4096;

/** Inclusive bounds for the normalized crop box (a fraction of the image). */
export const CONTENT_CROP_BOUND = Object.freeze({ minimum: 0, maximum: 1 });
/** Inclusive bounds for the bounded CSS 3D transforms. */
export const CONTENT_ROTATION_BOUND = Object.freeze({ minimum: -180, maximum: 180 });
export const CONTENT_TRANSLATE_Z_BOUND = Object.freeze({ minimum: -400, maximum: 400 });
export const CONTENT_PERSPECTIVE_BOUND = Object.freeze({ minimum: 100, maximum: 4000 });

/* ------------------------------------------------------- typed prop shapes */

/** A 1-based, inclusive line span to highlight. */
export interface CodeHighlightSpan {
  readonly startLine: number;
  readonly endLine: number;
}

/** A 1-based, inclusive line range to display. */
export interface CodeLineRange {
  readonly start: number;
  readonly end: number;
}

/** One line of an inline diff view. */
export interface CodeDiffLine {
  readonly kind: "context" | "add" | "remove";
  readonly text: string;
}

/** One step of a deterministic Magic Move morph sequence (`mode: "morph"`). */
export interface CodeMorphStep {
  readonly source: string;
  readonly title?: string;
  readonly holdFrames?: number;
  readonly transitionFrames?: number;
  readonly highlight?: readonly CodeHighlightSpan[];
}

/** Semantic callout bubble anchored to a line number (auto-positioned to avoid clipping). */
export interface CodeCallout {
  readonly line: number;
  readonly text: string;
  readonly placement?: "auto" | "right" | "bottom";
}

/** Props of the `content.code` component (typing / syntax highlight / diff / morph). */
export interface CodeComponentProps {
  readonly width: number;
  readonly height: number;
  /** The code to display (data; escaped, never evaluated — I-1/I-6, I-9). */
  readonly source: string;
  /** Language id from {@link CONTENT_CODE_LANGUAGES} (fixed list). */
  readonly language: ContentCodeLanguage;
  readonly mode?: "plain" | "typing" | "diff" | "morph";
  readonly lineRange?: CodeLineRange;
  readonly highlight?: readonly CodeHighlightSpan[];
  readonly diff?: readonly CodeDiffLine[];
  /** Multi-step Magic Move code evolution (`mode: "morph"`). */
  readonly steps?: readonly CodeMorphStep[];
  /** Decoupled visual skin synced to the active Style Pack family. */
  readonly skin?: ContentCodeSkin;
  /** Optional editor tab / filename label (e.g. `memo-cache.ts`). */
  readonly title?: string;
  /** Optional callout annotation anchored semantically to a line number. */
  readonly callout?: CodeCallout;
  /** Automatically zoom & center the viewport on `highlight` lines (no manual pixel guessing). */
  readonly autoFocusZoom?: boolean;
  /** Dim non-highlighted lines when `highlight` is present (defaults to true). */
  readonly dimUnfocused?: boolean;
  /** Characters revealed per frame in `typing` mode (default 2). */
  readonly typingRate?: number;
  readonly fontSize?: number;
  readonly background?: string;
  /** Readiness gate: false while font/image resources are still loading. */
  readonly assetsLoaded?: boolean;
}

/** One recorded terminal evidence entry (never executed — displayed only). */
export interface TerminalEntry {
  readonly command: string;
  readonly output: string;
  /** The recorded process exit code; a non-zero code is shown on screen. */
  readonly exitCode: number;
}

/** Props of the `content.terminal` component (recorded evidence replay). */
export interface TerminalReplayProps {
  readonly width: number;
  readonly height: number;
  readonly entries: readonly TerminalEntry[];
  readonly prompt?: string;
  /** Decoupled visual skin synced to the active Style Pack family. */
  readonly skin?: ContentCodeSkin;
  /** Optional window title bar label (e.g. `zsh — video-master`). */
  readonly title?: string;
  readonly typingRate?: number;
  readonly fontSize?: number;
  readonly background?: string;
  /** Readiness gate: false while font/image resources are still loading. */
  readonly assetsLoaded?: boolean;
}

/** One typed data series of a chart. */
export interface ChartSeries {
  readonly name: string;
  readonly values: readonly number[];
  readonly color?: string;
}

/** A chart axis (labels plus an optional bounded value range). */
export interface ChartAxis {
  readonly xLabel: string;
  readonly yLabel: string;
  readonly min?: number;
  readonly max?: number;
}

/** Props of the `content.chart` component (typed series + axis). */
export interface ChartComponentProps {
  readonly width: number;
  readonly height: number;
  readonly chartType: ContentChartType;
  readonly series: readonly ChartSeries[];
  readonly axis: ChartAxis;
  readonly background?: string;
  /** Readiness gate: false while font/image resources are still loading. */
  readonly assetsLoaded?: boolean;
}

/** One typed architecture node (a box on the diagram plane). */
export interface ArchitectureNode {
  readonly id: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** One typed architecture edge between two declared nodes. */
export interface ArchitectureEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
}

/** Props of the `content.architecture` component (typed nodes/edges → SVG). */
export interface ArchitectureDiagramProps {
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly ArchitectureNode[];
  readonly edges: readonly ArchitectureEdge[];
  readonly background?: string;
  /** Readiness gate: false while font/image resources are still loading. */
  readonly assetsLoaded?: boolean;
}

/** A normalized crop box, a fraction of the image in `[0, 1]`. */
export interface ImageCropBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A bounded image motion driven by the virtual clock. */
export interface ImagePlacementMotion {
  readonly kind: ContentImageMotion;
  /** Normalized start/end progress in `[0, 1]` for `pan`/`kenburns`. */
  readonly from?: number;
  readonly to?: number;
}

/** Props of the `content.image` component (a CAS asset reference). */
export interface ImagePlacementProps {
  readonly width: number;
  readonly height: number;
  /** A `sha256:<hex>` CAS content address — never a URL or path (I-7). */
  readonly assetHash: string;
  readonly fit: ContentImageFit;
  readonly crop?: ImageCropBox;
  readonly motion?: ImagePlacementMotion;
  readonly background?: string;
  /** Total composition length in frames (bounds the motion progress). */
  readonly durationInFrames?: number;
  /** Readiness gate: false while font/image resources are still loading. */
  readonly assetsLoaded?: boolean;
}

/** One bounded CSS 3D transform keyframe. */
export interface Css3dTransform {
  readonly rotateX?: number;
  readonly rotateY?: number;
  readonly rotateZ?: number;
  readonly translateZ?: number;
}

/** The content plane a CSS 3D component transforms. */
export interface Css3dPlane {
  readonly text?: string;
  readonly color?: string;
  readonly background?: string;
  readonly borderColor?: string;
}

/** Props of the `content.css3d` component (bounded transforms on a plane). */
export interface Css3dComponentProps {
  readonly width: number;
  readonly height: number;
  readonly plane: Css3dPlane;
  readonly transforms: readonly Css3dTransform[];
  readonly durationInFrames?: number;
  readonly perspective?: number;
  readonly background?: string;
  /** Readiness gate: false while font/image resources are still loading. */
  readonly assetsLoaded?: boolean;
}

/** The typed props of every FP37 content component, keyed by id. */
export interface ContentComponentPropsById {
  readonly "content.code": CodeComponentProps;
  readonly "content.terminal": TerminalReplayProps;
  readonly "content.chart": ChartComponentProps;
  readonly "content.architecture": ArchitectureDiagramProps;
  readonly "content.image": ImagePlacementProps;
  readonly "content.css3d": Css3dComponentProps;
}

/* ----------------------------------------------- FP08-style parameter domain */

/**
 * One declared parameter of a content component.
 *
 * The field vocabulary is the FP08 parameter domain (ACR-FACTORY-FP08-001 §6
 * item 4): `optional`, `default`, `minimum`, `maximum` and an enum domain. It is
 * closed and scalar — there is deliberately no "expression"/"script"/"path"
 * variant a model could use to smuggle executable content (I-1, I-9).
 */
export interface ContentComponentParameter {
  readonly name: string;
  /**
   * `text` is escaped display data; `cas-address` is the only asset reference;
   * `structure` is a typed nested value validated by the structural pass.
   */
  readonly kind: "number" | "boolean" | "string" | "enum" | "text" | "cas-address" | "structure";
  readonly enumValues?: readonly string[];
  readonly optional?: boolean;
  readonly default?: number | string | boolean;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly maxLength?: number;
}

/** The declared parameter schema of every content component (top-level fields). */
export const CONTENT_COMPONENT_PARAMETERS: Readonly<
  Record<ContentComponentId, readonly ContentComponentParameter[]>
> = Object.freeze({
  "content.code": [
    { name: "width", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
    { name: "height", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
    { name: "source", kind: "text", maxLength: CONTENT_MAX_TEXT_LENGTH },
    { name: "language", kind: "enum", enumValues: CONTENT_CODE_LANGUAGES },
    {
      name: "mode",
      kind: "enum",
      enumValues: ["plain", "typing", "diff", "morph"],
      optional: true,
      default: "plain",
    },
    { name: "lineRange", kind: "structure", optional: true },
    { name: "highlight", kind: "structure", optional: true },
    { name: "diff", kind: "structure", optional: true },
    { name: "steps", kind: "structure", optional: true },
    {
      name: "skin",
      kind: "enum",
      enumValues: CONTENT_CODE_SKINS,
      optional: true,
      default: "dark-2026",
    },
    { name: "title", kind: "text", optional: true, maxLength: 160 },
    { name: "callout", kind: "structure", optional: true },
    { name: "autoFocusZoom", kind: "boolean", optional: true, default: false },
    { name: "dimUnfocused", kind: "boolean", optional: true, default: true },
    { name: "typingRate", kind: "number", optional: true, default: 2, minimum: 0, maximum: 200 },
    { name: "fontSize", kind: "number", optional: true, default: 14, minimum: 6, maximum: 96 },
    { name: "background", kind: "string", optional: true },
    { name: "assetsLoaded", kind: "boolean", optional: true, default: true },
  ],
  "content.terminal": [
    { name: "width", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
    { name: "height", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
    { name: "entries", kind: "structure" },
    { name: "prompt", kind: "string", optional: true, default: "$" },
    {
      name: "skin",
      kind: "enum",
      enumValues: CONTENT_CODE_SKINS,
      optional: true,
      default: "apple-terminal-pro",
    },
    { name: "title", kind: "text", optional: true, maxLength: 160 },
    { name: "typingRate", kind: "number", optional: true, default: 4, minimum: 0, maximum: 200 },
    { name: "fontSize", kind: "number", optional: true, default: 14, minimum: 6, maximum: 96 },
    { name: "background", kind: "string", optional: true },
    { name: "assetsLoaded", kind: "boolean", optional: true, default: true },
  ],
  "content.chart": [
    { name: "width", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
    { name: "height", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
    { name: "chartType", kind: "enum", enumValues: CONTENT_CHART_TYPES },
    { name: "series", kind: "structure" },
    { name: "axis", kind: "structure" },
    { name: "background", kind: "string", optional: true },
    { name: "assetsLoaded", kind: "boolean", optional: true, default: true },
  ],
  "content.architecture": [
    { name: "width", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
    { name: "height", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
    { name: "nodes", kind: "structure" },
    { name: "edges", kind: "structure" },
    { name: "background", kind: "string", optional: true },
    { name: "assetsLoaded", kind: "boolean", optional: true, default: true },
  ],
  "content.image": [
    { name: "width", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
    { name: "height", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
    { name: "assetHash", kind: "cas-address" },
    { name: "fit", kind: "enum", enumValues: CONTENT_IMAGE_FITS, optional: true, default: "cover" },
    { name: "crop", kind: "structure", optional: true },
    { name: "motion", kind: "structure", optional: true },
    { name: "durationInFrames", kind: "number", optional: true, minimum: 1, maximum: 100000 },
    { name: "background", kind: "string", optional: true },
    { name: "assetsLoaded", kind: "boolean", optional: true, default: true },
  ],
  "content.css3d": [
    { name: "width", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
    { name: "height", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
    { name: "plane", kind: "structure" },
    { name: "transforms", kind: "structure" },
    { name: "durationInFrames", kind: "number", optional: true, minimum: 1, maximum: 100000 },
    {
      name: "perspective",
      kind: "number",
      optional: true,
      default: 800,
      minimum: CONTENT_PERSPECTIVE_BOUND.minimum,
      maximum: CONTENT_PERSPECTIVE_BOUND.maximum,
    },
    { name: "background", kind: "string", optional: true },
    { name: "assetsLoaded", kind: "boolean", optional: true, default: true },
  ],
});

/* -------------------------------------------------------------- validation */

/** Stable, fail-closed issue codes emitted by the content-component validator. */
export const CONTENT_COMPONENT_ISSUE_CODES = [
  /** The component id is not one FP37 registers. */
  "CONTENT_PARAM_UNKNOWN_COMPONENT",
  /** A required parameter is absent. */
  "CONTENT_PARAM_MISSING",
  /** A parameter has the wrong scalar type. */
  "CONTENT_PARAM_TYPE",
  /** A language id is not in the fixed list. */
  "CONTENT_PARAM_UNKNOWN_LANGUAGE",
  /** A chart type is not in the fixed list. */
  "CONTENT_PARAM_UNKNOWN_CHART_TYPE",
  /** An enum value is not an allowed member. */
  "CONTENT_PARAM_UNKNOWN_ENUM",
  /** Display text exceeds a length cap. */
  "CONTENT_PARAM_TEXT_TOO_LONG",
  /** A list exceeds its item cap. */
  "CONTENT_PARAM_TOO_MANY",
  /** A number is outside its closed range. */
  "CONTENT_PARAM_OUT_OF_RANGE",
  /** A value names a filesystem path or network URL where CAS is required. */
  "CONTENT_PARAM_PATH",
  /** A value smuggles a script / code string into a token field. */
  "CONTENT_PARAM_SCRIPT",
  /** A parameter is not declared by the component. */
  "CONTENT_PARAM_UNDECLARED",
  /** A nested structure is malformed (endpoint mismatch, bad span, ...). */
  "CONTENT_PARAM_STRUCTURE",
] as const;

/** One member of {@link CONTENT_COMPONENT_ISSUE_CODES}. */
export type ContentComponentIssueCode = (typeof CONTENT_COMPONENT_ISSUE_CODES)[number];

/** One validation problem, addressed to a precise location. */
export interface ContentComponentIssue {
  readonly path: string;
  readonly code: ContentComponentIssueCode;
  readonly message: string;
}

/** The fail-closed result of validating one component's parameters. */
export interface ContentComponentValidation {
  readonly valid: boolean;
  readonly issues: readonly ContentComponentIssue[];
}

/**
 * Structured, fail-closed error thrown when a component's parameters fail
 * validation. The component wrappers call {@link assertContentComponentParams}
 * at the start of `render`, so an invalid parameter set is refused BEFORE any
 * pixels are produced.
 */
export class ContentComponentParamError extends Error {
  public readonly issues: readonly ContentComponentIssue[];

  public constructor(issues: readonly ContentComponentIssue[]) {
    const first = issues[0];
    super(
      `${first?.code ?? "CONTENT_PARAM_MISSING"}: ${first?.message ?? "invalid content-component parameters"}` +
        (issues.length > 1 ? ` (+${issues.length - 1} more)` : ""),
    );
    this.name = "ContentComponentParamError";
    this.issues = issues;
  }
}

const CAS_ADDRESS = /^sha256:[0-9a-f]{64}$/;
const EXTERNAL_SCHEME = /^(?:https?|wss?|ftp|file):\/\//i;
const PATH_LIKE = /(?:^|[^0-9a-z_])(?:\/|\\|\.\.\/|\.\.\\|[a-z]:[\\/])/i;
const SCRIPT_LIKE =
  /<script|<\/script|javascript:|=>|\brequire\s*\(|\bfunction\s*\(|;\s*(?:rm|cat|curl|wget|sh|bash)\b/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPathLike(value: string): boolean {
  return EXTERNAL_SCHEME.test(value.trim()) || value.startsWith("//") || PATH_LIKE.test(value);
}

function describe(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return String(value);
  if (value === null) return "null";
  return typeof value;
}

function checkScalar(
  parameter: ContentComponentParameter,
  value: unknown,
  issues: ContentComponentIssue[],
): void {
  const path = `params.${parameter.name}`;
  switch (parameter.kind) {
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        issues.push({
          path,
          code: "CONTENT_PARAM_TYPE",
          message: `${path} must be a finite number, got ${describe(value)}`,
        });
        return;
      }
      if (typeof parameter.minimum === "number" && value < parameter.minimum) {
        issues.push({
          path,
          code: "CONTENT_PARAM_OUT_OF_RANGE",
          message: `${path} must be >= ${parameter.minimum}, got ${value}`,
        });
      }
      if (typeof parameter.maximum === "number" && value > parameter.maximum) {
        issues.push({
          path,
          code: "CONTENT_PARAM_OUT_OF_RANGE",
          message: `${path} must be <= ${parameter.maximum}, got ${value}`,
        });
      }
      return;
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        issues.push({
          path,
          code: "CONTENT_PARAM_TYPE",
          message: `${path} must be a boolean, got ${describe(value)}`,
        });
      }
      return;
    }
    case "string": {
      if (typeof value !== "string") {
        issues.push({
          path,
          code: "CONTENT_PARAM_TYPE",
          message: `${path} must be a string, got ${describe(value)}`,
        });
        return;
      }
      if (isPathLike(value)) {
        issues.push({
          path,
          code: "CONTENT_PARAM_PATH",
          message: `${path} must not be a filesystem path or network URL, got ${describe(value)}`,
        });
      }
      return;
    }
    case "text": {
      if (typeof value !== "string") {
        issues.push({
          path,
          code: "CONTENT_PARAM_TYPE",
          message: `${path} must be a string, got ${describe(value)}`,
        });
        return;
      }
      const cap = parameter.maxLength ?? CONTENT_MAX_TEXT_LENGTH;
      if (value.length > cap) {
        issues.push({
          path,
          code: "CONTENT_PARAM_TEXT_TOO_LONG",
          message: `${path} length ${value.length} exceeds cap ${cap}`,
        });
      }
      return;
    }
    case "enum": {
      const allowed = parameter.enumValues ?? [];
      if (typeof value !== "string" || !allowed.includes(value)) {
        const code: ContentComponentIssueCode =
          parameter.name === "language"
            ? "CONTENT_PARAM_UNKNOWN_LANGUAGE"
            : parameter.name === "chartType"
              ? "CONTENT_PARAM_UNKNOWN_CHART_TYPE"
              : "CONTENT_PARAM_UNKNOWN_ENUM";
        // A non-member that LOOKS like script or a path is reported as such,
        // so the refusal names the real problem (I-1/I-2).
        const looksScript = typeof value === "string" && SCRIPT_LIKE.test(value);
        const looksPath = typeof value === "string" && isPathLike(value);
        issues.push({
          path,
          code: looksScript ? "CONTENT_PARAM_SCRIPT" : looksPath ? "CONTENT_PARAM_PATH" : code,
          message: looksScript
            ? `${path} must be a declared ${parameter.name}, not a script string: ${describe(value)}`
            : looksPath
              ? `${path} must be a declared ${parameter.name}, not a path: ${describe(value)}`
              : `${path} must be one of ${allowed.map((v) => JSON.stringify(v)).join(" | ")}, got ${describe(value)}`,
        });
      }
      return;
    }
    case "cas-address": {
      if (typeof value !== "string" || !CAS_ADDRESS.test(value)) {
        issues.push({
          path,
          code:
            isPathLike(String(value)) || EXTERNAL_SCHEME.test(String(value))
              ? "CONTENT_PARAM_PATH"
              : "CONTENT_PARAM_TYPE",
          message: `${path} must be a sha256:<hex> CAS content address (I-7), got ${describe(value)}`,
        });
      }
      return;
    }
    case "structure": {
      // Nested values are validated by the structural pass; the scalar layer
      // only declares them so an undeclared-key check stays honest.
      return;
    }
  }
}

function checkText(path: string, value: unknown, issues: ContentComponentIssue[]): void {
  if (typeof value !== "string") {
    issues.push({ path, code: "CONTENT_PARAM_TYPE", message: `${path} must be a string` });
    return;
  }
  if (value.length > CONTENT_MAX_TEXT_LENGTH) {
    issues.push({
      path,
      code: "CONTENT_PARAM_TEXT_TOO_LONG",
      message: `${path} length ${value.length} exceeds cap ${CONTENT_MAX_TEXT_LENGTH}`,
    });
  }
}

function checkToken(path: string, value: unknown, issues: ContentComponentIssue[]): void {
  if (typeof value !== "string") {
    issues.push({ path, code: "CONTENT_PARAM_TYPE", message: `${path} must be a string` });
    return;
  }
  if (value.length > CONTENT_MAX_LINE_LENGTH) {
    issues.push({
      path,
      code: "CONTENT_PARAM_TEXT_TOO_LONG",
      message: `${path} length ${value.length} exceeds cap ${CONTENT_MAX_LINE_LENGTH}`,
    });
  }
}

function checkArrayCap(
  path: string,
  value: unknown,
  cap: number,
  issues: ContentComponentIssue[],
): readonly unknown[] | null {
  if (!Array.isArray(value)) {
    issues.push({ path, code: "CONTENT_PARAM_TYPE", message: `${path} must be an array` });
    return null;
  }
  if (value.length > cap) {
    issues.push({
      path,
      code: "CONTENT_PARAM_TOO_MANY",
      message: `${path} has ${value.length} items; cap is ${cap}`,
    });
  }
  return value;
}

function checkBounded(
  path: string,
  value: unknown,
  bound: { readonly minimum: number; readonly maximum: number },
  issues: ContentComponentIssue[],
): void {
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    issues.push({ path, code: "CONTENT_PARAM_TYPE", message: `${path} must be a finite number` });
    return;
  }
  if (value < bound.minimum || value > bound.maximum) {
    issues.push({
      path,
      code: "CONTENT_PARAM_OUT_OF_RANGE",
      message: `${path} must be within [${bound.minimum}, ${bound.maximum}], got ${value}`,
    });
  }
}

function checkStructural(
  id: ContentComponentId,
  params: Record<string, unknown>,
  issues: ContentComponentIssue[],
): void {
  switch (id) {
    case "content.code": {
      const source = params["source"];
      const lineCount = typeof source === "string" ? source.split("\n").length : 0;
      const range = params["lineRange"];
      if (range !== undefined) {
        if (
          !isRecord(range) ||
          typeof range["start"] !== "number" ||
          typeof range["end"] !== "number"
        ) {
          issues.push({
            path: "params.lineRange",
            code: "CONTENT_PARAM_STRUCTURE",
            message: "params.lineRange must be { start, end }",
          });
        } else if (
          (range["start"] as number) < 1 ||
          (range["end"] as number) < (range["start"] as number) ||
          (range["end"] as number) > lineCount
        ) {
          issues.push({
            path: "params.lineRange",
            code: "CONTENT_PARAM_STRUCTURE",
            message: `params.lineRange [${range["start"]}, ${range["end"]}] is outside 1..${lineCount}`,
          });
        }
      }
      const highlight = params["highlight"];
      if (highlight !== undefined) {
        const spans = checkArrayCap("params.highlight", highlight, CONTENT_MAX_NODES, issues);
        for (const [index, span] of (spans ?? []).entries()) {
          if (
            !isRecord(span) ||
            typeof span["startLine"] !== "number" ||
            typeof span["endLine"] !== "number" ||
            span["startLine"] < 1 ||
            span["endLine"] < span["startLine"] ||
            span["endLine"] > lineCount
          ) {
            issues.push({
              path: `params.highlight[${index}]`,
              code: "CONTENT_PARAM_STRUCTURE",
              message: `highlight[${index}] must be { startLine, endLine } within 1..${lineCount}`,
            });
          }
        }
      }
      const diff = params["diff"];
      if (diff !== undefined) {
        const lines = checkArrayCap("params.diff", diff, CONTENT_MAX_NODES * 8, issues);
        for (const [index, line] of (lines ?? []).entries()) {
          if (
            !isRecord(line) ||
            (line["kind"] !== "context" && line["kind"] !== "add" && line["kind"] !== "remove")
          ) {
            issues.push({
              path: `params.diff[${index}]`,
              code: "CONTENT_PARAM_STRUCTURE",
              message: `diff[${index}].kind must be context|add|remove`,
            });
          } else {
            checkText(`params.diff[${index}].text`, line["text"], issues);
          }
        }
      }
      const steps = params["steps"];
      if (steps !== undefined) {
        const list = checkArrayCap("params.steps", steps, 16, issues);
        for (const [index, step] of (list ?? []).entries()) {
          if (!isRecord(step) || typeof step["source"] !== "string") {
            issues.push({
              path: `params.steps[${index}]`,
              code: "CONTENT_PARAM_STRUCTURE",
              message: `steps[${index}] must be { source, ... }`,
            });
          } else {
            checkText(`params.steps[${index}].source`, step["source"], issues);
            if (step["title"] !== undefined) {
              checkText(`params.steps[${index}].title`, step["title"], issues);
            }
          }
        }
      }
      const callout = params["callout"];
      if (callout !== undefined) {
        if (
          !isRecord(callout) ||
          typeof callout["line"] !== "number" ||
          !Number.isInteger(callout["line"]) ||
          callout["line"] < 1 ||
          typeof callout["text"] !== "string"
        ) {
          issues.push({
            path: "params.callout",
            code: "CONTENT_PARAM_STRUCTURE",
            message: "params.callout must be { line: integer >= 1, text: string }",
          });
        } else {
          checkText("params.callout.text", callout["text"], issues);
        }
      }
      return;
    }
    case "content.terminal": {
      const entries = checkArrayCap(
        "params.entries",
        params["entries"],
        CONTENT_MAX_TERMINAL_ENTRIES,
        issues,
      );
      for (const [index, entry] of (entries ?? []).entries()) {
        if (!isRecord(entry)) {
          issues.push({
            path: `params.entries[${index}]`,
            code: "CONTENT_PARAM_STRUCTURE",
            message: `entries[${index}] must be an object`,
          });
          continue;
        }
        checkToken(`params.entries[${index}].command`, entry["command"], issues);
        checkText(`params.entries[${index}].output`, entry["output"], issues);
        if (typeof entry["exitCode"] !== "number" || !Number.isInteger(entry["exitCode"])) {
          issues.push({
            path: `params.entries[${index}].exitCode`,
            code: "CONTENT_PARAM_STRUCTURE",
            message: `entries[${index}].exitCode must be an integer`,
          });
        }
      }
      return;
    }
    case "content.chart": {
      const series = checkArrayCap("params.series", params["series"], CONTENT_MAX_SERIES, issues);
      for (const [index, entry] of (series ?? []).entries()) {
        if (!isRecord(entry)) {
          issues.push({
            path: `params.series[${index}]`,
            code: "CONTENT_PARAM_STRUCTURE",
            message: `series[${index}] must be an object`,
          });
          continue;
        }
        checkToken(`params.series[${index}].name`, entry["name"], issues);
        const values = checkArrayCap(
          `params.series[${index}].values`,
          entry["values"],
          CONTENT_MAX_POINTS_PER_SERIES,
          issues,
        );
        for (const [vi, v] of (values ?? []).entries()) {
          if (typeof v !== "number" || !Number.isFinite(v)) {
            issues.push({
              path: `params.series[${index}].values[${vi}]`,
              code: "CONTENT_PARAM_STRUCTURE",
              message: `series[${index}].values[${vi}] must be a finite number`,
            });
          }
        }
      }
      const axis = params["axis"];
      if (!isRecord(axis)) {
        issues.push({
          path: "params.axis",
          code: "CONTENT_PARAM_STRUCTURE",
          message: "params.axis must be { xLabel, yLabel }",
        });
      } else {
        checkToken("params.axis.xLabel", axis["xLabel"], issues);
        checkToken("params.axis.yLabel", axis["yLabel"], issues);
      }
      return;
    }
    case "content.architecture": {
      const nodes = checkArrayCap("params.nodes", params["nodes"], CONTENT_MAX_NODES, issues);
      const ids = new Set<string>();
      for (const [index, node] of (nodes ?? []).entries()) {
        if (
          !isRecord(node) ||
          typeof node["id"] !== "string" ||
          typeof node["x"] !== "number" ||
          typeof node["y"] !== "number" ||
          typeof node["width"] !== "number" ||
          typeof node["height"] !== "number"
        ) {
          issues.push({
            path: `params.nodes[${index}]`,
            code: "CONTENT_PARAM_STRUCTURE",
            message: `nodes[${index}] must be { id, label, x, y, width, height }`,
          });
          continue;
        }
        checkToken(`params.nodes[${index}].label`, node["label"], issues);
        ids.add(node["id"]);
      }
      const edges = checkArrayCap("params.edges", params["edges"], CONTENT_MAX_EDGES, issues);
      for (const [index, edge] of (edges ?? []).entries()) {
        if (!isRecord(edge) || typeof edge["from"] !== "string" || typeof edge["to"] !== "string") {
          issues.push({
            path: `params.edges[${index}]`,
            code: "CONTENT_PARAM_STRUCTURE",
            message: `edges[${index}] must be { from, to }`,
          });
          continue;
        }
        if (!ids.has(edge["from"]) || !ids.has(edge["to"])) {
          issues.push({
            path: `params.edges[${index}]`,
            code: "CONTENT_PARAM_STRUCTURE",
            message: `edges[${index}] references an undeclared node id`,
          });
        }
      }
      return;
    }
    case "content.image": {
      const crop = params["crop"];
      if (crop !== undefined) {
        if (
          !isRecord(crop) ||
          typeof crop["x"] !== "number" ||
          typeof crop["y"] !== "number" ||
          typeof crop["width"] !== "number" ||
          typeof crop["height"] !== "number"
        ) {
          issues.push({
            path: "params.crop",
            code: "CONTENT_PARAM_STRUCTURE",
            message: "params.crop must be { x, y, width, height }",
          });
        } else {
          checkBounded("params.crop.x", crop["x"], CONTENT_CROP_BOUND, issues);
          checkBounded("params.crop.y", crop["y"], CONTENT_CROP_BOUND, issues);
          checkBounded("params.crop.width", crop["width"], CONTENT_CROP_BOUND, issues);
          checkBounded("params.crop.height", crop["height"], CONTENT_CROP_BOUND, issues);
          if (
            typeof crop["x"] === "number" &&
            typeof crop["width"] === "number" &&
            crop["x"] + crop["width"] > 1 + 1e-9
          ) {
            issues.push({
              path: "params.crop",
              code: "CONTENT_PARAM_OUT_OF_RANGE",
              message: "params.crop.x + width must be <= 1",
            });
          }
        }
      }
      const motion = params["motion"];
      if (motion !== undefined) {
        if (!isRecord(motion) || !CONTENT_IMAGE_MOTIONS.includes(motion["kind"] as never)) {
          issues.push({
            path: "params.motion",
            code: "CONTENT_PARAM_STRUCTURE",
            message: `params.motion.kind must be one of ${CONTENT_IMAGE_MOTIONS.join(" | ")}`,
          });
        } else {
          checkBounded("params.motion.from", motion["from"], CONTENT_CROP_BOUND, issues);
          checkBounded("params.motion.to", motion["to"], CONTENT_CROP_BOUND, issues);
        }
      }
      return;
    }
    case "content.css3d": {
      const transforms = checkArrayCap(
        "params.transforms",
        params["transforms"],
        CONTENT_MAX_TRANSFORMS,
        issues,
      );
      for (const [index, t] of (transforms ?? []).entries()) {
        if (!isRecord(t)) {
          issues.push({
            path: `params.transforms[${index}]`,
            code: "CONTENT_PARAM_STRUCTURE",
            message: `transforms[${index}] must be an object`,
          });
          continue;
        }
        checkBounded(
          `params.transforms[${index}].rotateX`,
          t["rotateX"],
          CONTENT_ROTATION_BOUND,
          issues,
        );
        checkBounded(
          `params.transforms[${index}].rotateY`,
          t["rotateY"],
          CONTENT_ROTATION_BOUND,
          issues,
        );
        checkBounded(
          `params.transforms[${index}].rotateZ`,
          t["rotateZ"],
          CONTENT_ROTATION_BOUND,
          issues,
        );
        checkBounded(
          `params.transforms[${index}].translateZ`,
          t["translateZ"],
          CONTENT_TRANSLATE_Z_BOUND,
          issues,
        );
      }
      const plane = params["plane"];
      if (plane === undefined) {
        issues.push({
          path: "params.plane",
          code: "CONTENT_PARAM_MISSING",
          message: "params.plane is required",
        });
      } else if (!isRecord(plane)) {
        issues.push({
          path: "params.plane",
          code: "CONTENT_PARAM_STRUCTURE",
          message: "params.plane must be an object",
        });
      } else if (plane["text"] !== undefined) {
        checkText("params.plane.text", plane["text"], issues);
      }
      return;
    }
  }
}

/**
 * Validate one content component's parameters against its declared schema and
 * structural rules. Pure and fail-closed: it inspects only the value handed to
 * it — no filesystem, no dynamic loading, no code interpretation (I-1, I-9).
 */
export function validateContentComponentParams(
  id: string,
  params: unknown,
): ContentComponentValidation {
  if (!isContentComponentId(id)) {
    return {
      valid: false,
      issues: [
        {
          path: "id",
          code: "CONTENT_PARAM_UNKNOWN_COMPONENT",
          message: `"${id}" is not a registered content component`,
        },
      ],
    };
  }
  if (!isRecord(params)) {
    return {
      valid: false,
      issues: [
        { path: "params", code: "CONTENT_PARAM_TYPE", message: "params must be a plain object" },
      ],
    };
  }
  const issues: ContentComponentIssue[] = [];
  const schema = CONTENT_COMPONENT_PARAMETERS[id];
  for (const parameter of schema) {
    const value = params[parameter.name];
    if (value === undefined) {
      if (parameter.optional === true) continue;
      issues.push({
        path: `params.${parameter.name}`,
        code: "CONTENT_PARAM_MISSING",
        message: `params.${parameter.name} is required and is missing`,
      });
      continue;
    }
    checkScalar(parameter, value, issues);
  }
  const declared = new Set(schema.map((p) => p.name));
  for (const key of Object.keys(params)) {
    if (!declared.has(key)) {
      issues.push({
        path: `params.${key}`,
        code: "CONTENT_PARAM_UNDECLARED",
        message: `params.${key} is not a declared parameter of ${id}`,
      });
    }
  }
  // Structural checks run only when the scalar layer is clean, so the issue list
  // stays precise (an array of the wrong type is not then re-reported per item).
  if (issues.length === 0) {
    checkStructural(id, params, issues);
  }
  if (issues.length > 0) {
    return { valid: false, issues: Object.freeze(issues) };
  }
  return { valid: true, issues: Object.freeze([]) };
}

/**
 * Validate and fail closed: throws {@link ContentComponentParamError} naming the
 * first issue when the parameters are not admissible. The component wrappers call
 * this at the top of `render`, so no frame is produced for an illegal parameter
 * set ("rejected before render", node §10/§11).
 */
export function assertContentComponentParams<TParams>(id: string, params: TParams): TParams {
  const result = validateContentComponentParams(id, params);
  if (!result.valid) throw new ContentComponentParamError(result.issues);
  return params;
}

/**
 * Contract-level assertion mirroring the FP09 readiness gate: the component id
 * must be a registered FP37 content component. Purely structural.
 */
export function assertContentComponentId(value: unknown): ContentComponentId {
  if (!isContentComponentId(value)) {
    throw new ContentComponentParamError([
      {
        path: "id",
        code: "CONTENT_PARAM_UNKNOWN_COMPONENT",
        message: `"${String(value)}" is not a registered content component`,
      },
    ]);
  }
  return value;
}

/* ------------------------------------------ FP36 pack-manifest data entries */

/** One component entry of the FP37 pack manifest (data only; FP36 consumes it). */
export interface ContentComponentPackEntry {
  readonly id: ContentComponentId;
  readonly version: string;
  /** Honest state drawn from the FP07 vocabulary (contract.ts). */
  readonly implementationStatus: "sample" | "wired" | "external";
  /** Purely descriptive references to the proving checks (never executable). */
  readonly checks: readonly string[];
}

/**
 * The FP37 pack manifest entries.
 *
 * This is a plain DATA list — no loader, no schema, no install path (FP36 owns
 * that, node document §6 item 7: "provide a manifest entry FP36 can consume";
 * FP36 itself is not built here). Every component is `wired`: its invocation is
 * consumed by the render path and proven frame-deterministic (node §10).
 */
export const CONTENT_COMPONENT_PACK = Object.freeze({
  packId: "content-component-pack-v1",
  version: CONTENT_COMPONENT_VERSION,
  components: Object.freeze([
    {
      id: "content.code",
      version: CONTENT_COMPONENT_VERSION,
      implementationStatus: "wired",
      checks: ["packages/renderer-native/src/host-style-packs.integration.test.ts"],
    },
    {
      id: "content.terminal",
      version: CONTENT_COMPONENT_VERSION,
      implementationStatus: "wired",
      checks: ["packages/renderer-native/src/host-style-packs.integration.test.ts"],
    },
    {
      id: "content.chart",
      version: CONTENT_COMPONENT_VERSION,
      implementationStatus: "wired",
      checks: ["packages/renderer-native/src/host-style-packs.integration.test.ts"],
    },
    {
      id: "content.architecture",
      version: CONTENT_COMPONENT_VERSION,
      implementationStatus: "wired",
      checks: ["packages/renderer-native/src/host-style-packs.integration.test.ts"],
    },
    {
      id: "content.image",
      version: CONTENT_COMPONENT_VERSION,
      implementationStatus: "wired",
      checks: ["packages/renderer-native/src/host-style-packs.integration.test.ts"],
    },
    {
      id: "content.css3d",
      version: CONTENT_COMPONENT_VERSION,
      implementationStatus: "wired",
      checks: ["packages/renderer-native/src/host-style-packs.integration.test.ts"],
    },
  ] as readonly ContentComponentPackEntry[]),
});
