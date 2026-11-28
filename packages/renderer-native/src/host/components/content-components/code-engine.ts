// Stage 2 — Decoupled Editor-Grade Code & Terminal Engine.
//
// Pure, synchronous, deterministic React element builders (zero WASM/async,
// zero DOM reflow, zero network, zero RNG — 100% compatible with FP09 purity
// guards and out-of-order frame rendering).
//
// Design principles:
//   1. Mechanism vs Skin decoupling: 7 distinct Style-Pack-aligned skins
//      (`dark-2026`, `apple-terminal-pro`, `swiss-light`, `neobrutalist`,
//      `archival-paper`, `manim-board`, `minimal`) drive all colors, chrome,
//      borders, and shadows.
//   2. Rich semantic tokenization: keywords, types/classes, functions,
//      properties, strings, numbers, decorators, comments, operators.
//   3. Pure-function Magic Move (`mode: "morph"` + `steps[]`): LCS line diff
//      with cubic-in-out vertical glide & fade, driven strictly by `frame`.
//   4. Semantic Focus Auto-Zoom: model passes `highlight` + `autoFocusZoom`
//      instead of guessing pixel coordinates.
//   5. Auto-fit Callout Bubble: deterministic CJK/Latin width estimation keeps
//      annotations inside safe frame bounds.

import type {
  CodeCallout,
  CodeComponentProps,
  CodeDiffLine,
  CodeHighlightSpan,
  CodeMorphStep,
  ContentCodeSkin,
  TerminalReplayProps,
} from "@motion/core/frame-component";
import { createElement, type CSSProperties, type ReactNode } from "react";

const LOCKED_MONO = '"VM JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const LOCKED_SANS = '"VM Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

export interface CodeSkinTheme {
  readonly id: ContentCodeSkin;
  readonly isLight: boolean;
  readonly stageBackground: string;
  readonly stageGridColor?: string;
  readonly glowA?: string;
  readonly glowB?: string;
  readonly windowBg: string;
  readonly headerBg: string;
  readonly border: string;
  readonly borderRadius: number;
  readonly shadow: string;
  readonly chromeStyle: "macos" | "swiss" | "brutalist" | "archival" | "none";
  readonly text: string;
  readonly gutter: string;
  readonly accent: string;
  readonly highlightBg: string;
  readonly highlightBorder: string;
  readonly diffAddBg: string;
  readonly diffAddText: string;
  readonly diffRemoveBg: string;
  readonly diffRemoveText: string;
  readonly calloutBg: string;
  readonly calloutText: string;
  readonly calloutBorder: string;
  readonly promptColor: string;
  readonly tokens: {
    readonly kw: string;
    readonly type: string;
    readonly fn: string;
    readonly prop: string;
    readonly str: string;
    readonly num: string;
    readonly com: string;
    readonly dec: string;
    readonly op: string;
  };
}

export const CODE_SKIN_THEMES: Readonly<Record<ContentCodeSkin, CodeSkinTheme>> = Object.freeze({
  "dark-2026": {
    id: "dark-2026",
    isLight: false,
    stageBackground:
      "radial-gradient(1200px 700px at 50% 18%, #101b2e 0%, #070b14 58%, #04060c 100%)",
    stageGridColor: "rgba(96, 165, 250, 0.06)",
    glowA: "rgba(56, 189, 248, 0.20)",
    glowB: "rgba(129, 140, 248, 0.18)",
    windowBg: "rgba(13, 18, 30, 0.94)",
    headerBg: "rgba(22, 30, 48, 0.96)",
    border: "1px solid rgba(148, 163, 184, 0.22)",
    borderRadius: 16,
    shadow: "0 28px 80px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.04) inset",
    chromeStyle: "macos",
    text: "#e2e8f0",
    gutter: "#4b5a72",
    accent: "#38bdf8",
    highlightBg: "rgba(56, 189, 248, 0.13)",
    highlightBorder: "#38bdf8",
    diffAddBg: "rgba(34, 197, 94, 0.14)",
    diffAddText: "#86efac",
    diffRemoveBg: "rgba(244, 63, 94, 0.15)",
    diffRemoveText: "#fda4af",
    calloutBg: "rgba(15, 23, 42, 0.96)",
    calloutText: "#f1f5f9",
    calloutBorder: "1px solid rgba(56, 189, 248, 0.55)",
    promptColor: "#4ade80",
    tokens: {
      kw: "#c084fc",
      type: "#38bdf8",
      fn: "#60a5fa",
      prop: "#93c5fd",
      str: "#86efac",
      num: "#fb923c",
      com: "#64748b",
      dec: "#f472b6",
      op: "#94a3b8",
    },
  },
  "apple-terminal-pro": {
    id: "apple-terminal-pro",
    isLight: false,
    stageBackground:
      "radial-gradient(1000px 620px at 50% 25%, #16181f 0%, #0a0b0f 65%, #050608 100%)",
    glowA: "rgba(34, 197, 94, 0.14)",
    glowB: "rgba(59, 130, 246, 0.12)",
    windowBg: "rgba(18, 20, 26, 0.96)",
    headerBg: "rgba(32, 35, 44, 0.98)",
    border: "1px solid rgba(255, 255, 255, 0.14)",
    borderRadius: 14,
    shadow: "0 24px 70px rgba(0, 0, 0, 0.72)",
    chromeStyle: "macos",
    text: "#e5e7eb",
    gutter: "#525866",
    accent: "#22c55e",
    highlightBg: "rgba(34, 197, 94, 0.14)",
    highlightBorder: "#22c55e",
    diffAddBg: "rgba(34, 197, 94, 0.16)",
    diffAddText: "#4ade80",
    diffRemoveBg: "rgba(239, 68, 68, 0.16)",
    diffRemoveText: "#f87171",
    calloutBg: "#181b22",
    calloutText: "#f3f4f6",
    calloutBorder: "1px solid rgba(34, 197, 94, 0.5)",
    promptColor: "#22c55e",
    tokens: {
      kw: "#f472b6",
      type: "#67e8f9",
      fn: "#60a5fa",
      prop: "#d1d5db",
      str: "#a7f3d0",
      num: "#fbbf24",
      com: "#6b7280",
      dec: "#c084fc",
      op: "#9ca3af",
    },
  },
  "swiss-light": {
    id: "swiss-light",
    isLight: true,
    stageBackground: "linear-gradient(180deg, #f8f9fb 0%, #eef1f5 100%)",
    stageGridColor: "rgba(15, 23, 42, 0.04)",
    windowBg: "#ffffff",
    headerBg: "#f8fafc",
    border: "1px solid #cbd5e1",
    borderRadius: 6,
    shadow: "0 16px 40px rgba(15, 23, 42, 0.08)",
    chromeStyle: "swiss",
    text: "#0f172a",
    gutter: "#94a3b8",
    accent: "#dc2626",
    highlightBg: "rgba(220, 38, 38, 0.07)",
    highlightBorder: "#dc2626",
    diffAddBg: "rgba(22, 163, 74, 0.10)",
    diffAddText: "#15803d",
    diffRemoveBg: "rgba(220, 38, 38, 0.10)",
    diffRemoveText: "#b91c1c",
    calloutBg: "#0f172a",
    calloutText: "#ffffff",
    calloutBorder: "1px solid #0f172a",
    promptColor: "#dc2626",
    tokens: {
      kw: "#b91c1c",
      type: "#0369a1",
      fn: "#6d28d9",
      prop: "#1e293b",
      str: "#15803d",
      num: "#c2410c",
      com: "#64748b",
      dec: "#be185d",
      op: "#475569",
    },
  },
  neobrutalist: {
    id: "neobrutalist",
    isLight: true,
    stageBackground: "#f7f3e3",
    windowBg: "#ffffff",
    headerBg: "#fde047",
    border: "3px solid #111111",
    borderRadius: 4,
    shadow: "10px 10px 0px #111111",
    chromeStyle: "brutalist",
    text: "#111111",
    gutter: "#737373",
    accent: "#2563eb",
    highlightBg: "rgba(253, 224, 71, 0.45)",
    highlightBorder: "#111111",
    diffAddBg: "#dcfce7",
    diffAddText: "#14532d",
    diffRemoveBg: "#fee2e2",
    diffRemoveText: "#7f1d1d",
    calloutBg: "#2563eb",
    calloutText: "#ffffff",
    calloutBorder: "3px solid #111111",
    promptColor: "#2563eb",
    tokens: {
      kw: "#dc2626",
      type: "#1d4ed8",
      fn: "#7c3aed",
      prop: "#111111",
      str: "#15803d",
      num: "#ea580c",
      com: "#737373",
      dec: "#be185d",
      op: "#111111",
    },
  },
  "archival-paper": {
    id: "archival-paper",
    isLight: true,
    stageBackground: "radial-gradient(1100px 700px at 50% 35%, #f6f1e6 0%, #e9e1cf 100%)",
    windowBg: "#fcf9f2",
    headerBg: "#efe8d8",
    border: "1px solid #c9bda6",
    borderRadius: 4,
    shadow: "0 18px 44px rgba(55, 42, 24, 0.14)",
    chromeStyle: "archival",
    text: "#231f1a",
    gutter: "#938874",
    accent: "#b45309",
    highlightBg: "rgba(245, 158, 11, 0.22)",
    highlightBorder: "#b45309",
    diffAddBg: "rgba(22, 163, 74, 0.12)",
    diffAddText: "#166534",
    diffRemoveBg: "rgba(185, 28, 28, 0.12)",
    diffRemoveText: "#991b1b",
    calloutBg: "#231f1a",
    calloutText: "#fcf9f2",
    calloutBorder: "1px solid #b45309",
    promptColor: "#b45309",
    tokens: {
      kw: "#9a3412",
      type: "#0f766e",
      fn: "#1d4ed8",
      prop: "#3f382e",
      str: "#166534",
      num: "#b45309",
      com: "#7c7262",
      dec: "#7e22ce",
      op: "#574f42",
    },
  },
  "manim-board": {
    id: "manim-board",
    isLight: false,
    stageBackground:
      "radial-gradient(1100px 680px at 50% 40%, #0f2030 0%, #07111a 70%, #04090e 100%)",
    stageGridColor: "rgba(56, 189, 248, 0.07)",
    glowA: "rgba(45, 212, 191, 0.14)",
    glowB: "rgba(250, 204, 21, 0.10)",
    windowBg: "rgba(9, 21, 33, 0.94)",
    headerBg: "rgba(14, 30, 46, 0.96)",
    border: "1px solid rgba(56, 189, 248, 0.28)",
    borderRadius: 10,
    shadow: "0 20px 60px rgba(0, 0, 0, 0.6)",
    chromeStyle: "swiss",
    text: "#e2f1f8",
    gutter: "#4a6c82",
    accent: "#facc15",
    highlightBg: "rgba(250, 204, 21, 0.14)",
    highlightBorder: "#facc15",
    diffAddBg: "rgba(45, 212, 191, 0.14)",
    diffAddText: "#5eead4",
    diffRemoveBg: "rgba(248, 113, 113, 0.15)",
    diffRemoveText: "#fca5a5",
    calloutBg: "#0d2236",
    calloutText: "#fef08a",
    calloutBorder: "1px solid rgba(250, 204, 21, 0.55)",
    promptColor: "#2dd4bf",
    tokens: {
      kw: "#38bdf8",
      type: "#facc15",
      fn: "#2dd4bf",
      prop: "#bae6fd",
      str: "#a7f3d0",
      num: "#fb923c",
      com: "#648399",
      dec: "#f472b6",
      op: "#7dd3fc",
    },
  },
  minimal: {
    id: "minimal",
    isLight: false,
    stageBackground: "#0b1020",
    windowBg: "transparent",
    headerBg: "transparent",
    border: "none",
    borderRadius: 0,
    shadow: "none",
    chromeStyle: "none",
    text: "#e2e8f0",
    gutter: "#546e7a",
    accent: "#38bdf8",
    highlightBg: "rgba(56, 189, 248, 0.16)",
    highlightBorder: "#38bdf8",
    diffAddBg: "rgba(34, 197, 94, 0.14)",
    diffAddText: "#86efac",
    diffRemoveBg: "rgba(244, 63, 94, 0.15)",
    diffRemoveText: "#fda4af",
    calloutBg: "#111827",
    calloutText: "#f8fafc",
    calloutBorder: "1px solid #38bdf8",
    promptColor: "#4ade80",
    tokens: {
      kw: "#c084fc",
      type: "#38bdf8",
      fn: "#60a5fa",
      prop: "#93c5fd",
      str: "#86efac",
      num: "#fb923c",
      com: "#64748b",
      dec: "#f472b6",
      op: "#94a3b8",
    },
  },
});

/* ----------------------------------------------------- semantic tokenizer */

const LANGUAGE_KEYWORDS: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  python: new Set([
    "def",
    "class",
    "return",
    "import",
    "from",
    "if",
    "else",
    "elif",
    "for",
    "while",
    "in",
    "not",
    "and",
    "or",
    "None",
    "True",
    "False",
    "lambda",
    "with",
    "as",
    "try",
    "except",
    "finally",
    "yield",
    "async",
    "await",
    "self",
    "pass",
    "raise",
    "match",
    "case",
  ]),
  typescript: new Set([
    "const",
    "let",
    "var",
    "function",
    "return",
    "import",
    "from",
    "export",
    "if",
    "else",
    "for",
    "while",
    "class",
    "interface",
    "type",
    "new",
    "await",
    "async",
    "readonly",
    "public",
    "private",
    "protected",
    "this",
    "null",
    "undefined",
    "true",
    "false",
    "as",
    "extends",
    "implements",
    "typeof",
    "keyof",
    "in",
    "of",
    "try",
    "catch",
    "throw",
    "switch",
    "case",
    "default",
    "break",
    "continue",
  ]),
  javascript: new Set([
    "const",
    "let",
    "var",
    "function",
    "return",
    "import",
    "from",
    "export",
    "if",
    "else",
    "for",
    "while",
    "class",
    "new",
    "await",
    "async",
    "this",
    "null",
    "undefined",
    "true",
    "false",
    "typeof",
    "in",
    "of",
    "try",
    "catch",
    "throw",
    "switch",
    "case",
    "default",
  ]),
  rust: new Set([
    "fn",
    "let",
    "mut",
    "pub",
    "struct",
    "enum",
    "impl",
    "match",
    "if",
    "else",
    "for",
    "while",
    "loop",
    "return",
    "use",
    "mod",
    "trait",
    "self",
    "Self",
    "true",
    "false",
    "where",
    "async",
    "await",
    "move",
    "ref",
    "type",
    "const",
    "static",
  ]),
  go: new Set([
    "func",
    "package",
    "import",
    "var",
    "const",
    "type",
    "struct",
    "interface",
    "if",
    "else",
    "for",
    "range",
    "return",
    "go",
    "defer",
    "nil",
    "true",
    "false",
    "chan",
    "select",
    "case",
    "map",
    "switch",
  ]),
  java: new Set([
    "public",
    "private",
    "protected",
    "class",
    "interface",
    "static",
    "void",
    "return",
    "if",
    "else",
    "for",
    "while",
    "new",
    "import",
    "package",
    "this",
    "null",
    "true",
    "false",
    "final",
    "extends",
    "implements",
    "record",
    "try",
    "catch",
  ]),
  sql: new Set([
    "SELECT",
    "FROM",
    "WHERE",
    "JOIN",
    "ON",
    "GROUP",
    "BY",
    "ORDER",
    "INSERT",
    "INTO",
    "VALUES",
    "UPDATE",
    "SET",
    "DELETE",
    "CREATE",
    "TABLE",
    "AS",
    "AND",
    "OR",
    "NOT",
    "NULL",
    "LIMIT",
    "LEFT",
    "INNER",
    "OUTER",
    "select",
    "from",
    "where",
    "join",
    "on",
    "group",
    "by",
    "order",
    "insert",
    "into",
    "values",
    "update",
    "set",
    "delete",
    "create",
    "table",
    "as",
    "and",
    "or",
    "not",
    "null",
    "limit",
  ]),
});

const BUILTIN_TYPES = new Set([
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Promise",
  "Array",
  "Record",
  "Readonly",
  "Partial",
  "Required",
  "Pick",
  "Omit",
  "Error",
  "Uint8Array",
  "Float32Array",
  "Date",
  "RegExp",
  "String",
  "Number",
  "Boolean",
  "Object",
  "Symbol",
  "BigInt",
  "Vec",
  "Option",
  "Result",
  "Box",
  "Arc",
  "Rc",
  "HashMap",
  "HashSet",
  "string",
  "number",
  "boolean",
  "void",
  "never",
  "unknown",
  "any",
  "int",
  "float",
  "str",
  "bool",
  "dict",
  "list",
  "tuple",
  "i32",
  "u32",
  "u64",
  "usize",
  "f64",
]);

export type SemanticTokenKind = keyof CodeSkinTheme["tokens"] | "plain";

export interface SemanticToken {
  readonly text: string;
  readonly kind: SemanticTokenKind;
}

function commentMarkerFor(language: string): string | null {
  if (language === "python" || language === "bash" || language === "yaml" || language === "r") {
    return "#";
  }
  if (language === "sql" || language === "lua" || language === "haskell") return "--";
  if (language === "json" || language === "text") return null;
  return "//";
}

/** Deterministic, rich single-line semantic tokenizer (no WASM / no async). */
export function tokenizeCodeLine(line: string, language: string): readonly SemanticToken[] {
  const keywords = LANGUAGE_KEYWORDS[language] ?? LANGUAGE_KEYWORDS["typescript"]!;
  const commentMarker = commentMarkerFor(language);
  const tokens: SemanticToken[] = [];

  // Split trailing inline comment safely outside strings
  let codePart = line;
  let commentPart = "";
  if (commentMarker !== null) {
    let quote: string | null = null;
    for (let i = 0; i <= line.length - commentMarker.length; i += 1) {
      const ch = line[i];
      if (quote !== null) {
        if (ch === "\\" && i + 1 < line.length) {
          i += 1;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        continue;
      }
      if (line.startsWith(commentMarker, i)) {
        codePart = line.slice(0, i);
        commentPart = line.slice(i);
        break;
      }
    }
  }

  const re =
    /(@[A-Za-z_][A-Za-z0-9_]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|0x[0-9a-fA-F_]+|\d[\d_]*(?:\.[\d_]+)?|[A-Za-z_$][A-Za-z0-9_$]*|\s+|[=<>!+\-*/%&|^~?:.,;()[\]{}]+)/g;
  let match: RegExpExecArray | null;
  let prevNonSpace = "";
  while ((match = re.exec(codePart)) !== null) {
    const text = match[0];
    const nextChar = codePart[re.lastIndex] ?? "";
    let kind: SemanticTokenKind = "plain";
    if (/^\s+$/.test(text)) {
      kind = "plain";
    } else if (text.startsWith("@")) {
      kind = "dec";
    } else if (text.startsWith('"') || text.startsWith("'") || text.startsWith("`")) {
      kind = "str";
    } else if (/^(?:0x|\d)/.test(text)) {
      kind = "num";
    } else if (/^[A-Za-z_$]/.test(text)) {
      if (keywords.has(text)) {
        kind = "kw";
      } else if (nextChar === "(") {
        kind = "fn";
      } else if (BUILTIN_TYPES.has(text) || /^[A-Z][A-Za-z0-9_]*$/.test(text)) {
        kind = "type";
      } else if (prevNonSpace === ".") {
        kind = "prop";
      } else {
        kind = "plain";
      }
    } else {
      kind = "op";
    }
    tokens.push({ text, kind });
    if (!/^\s+$/.test(text)) {
      prevNonSpace = text;
    }
  }

  if (commentPart.length > 0) {
    tokens.push({ text: commentPart, kind: "com" });
  }
  return tokens.length > 0 ? tokens : [{ text: line, kind: "plain" }];
}

/* ----------------------------------------------------- Magic Move engine */

export interface MorphVisualLine {
  readonly key: string;
  readonly text: string;
  readonly displayLineNumber: number;
  readonly yRow: number;
  readonly xOffsetPx: number;
  readonly opacity: number;
  readonly kind: "stay" | "add" | "remove";
  readonly highlighted: boolean;
}

function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

/** Longest Common Subsequence line pairing for deterministic Magic Move. */
function pairLinesLcs(
  fromLines: readonly string[],
  toLines: readonly string[],
): readonly { readonly fromIdx: number; readonly toIdx: number }[] {
  const m = fromLines.length;
  const n = toLines.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (fromLines[i] === toLines[j]) {
        dp[i]![j] = (dp[i + 1]?.[j + 1] ?? 0) + 1;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]?.[j] ?? 0, dp[i]?.[j + 1] ?? 0);
      }
    }
  }
  const pairs: { fromIdx: number; toIdx: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (fromLines[i] === toLines[j]) {
      pairs.push({ fromIdx: i, toIdx: j });
      i += 1;
      j += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

function buildHighlightSet(spans: readonly CodeHighlightSpan[] | undefined): ReadonlySet<number> {
  const set = new Set<number>();
  for (const span of spans ?? []) {
    for (let l = span.startLine; l <= span.endLine; l += 1) set.add(l);
  }
  return set;
}

/** Pure function: compute exact Magic Move line positions & opacities at `frame`. */
export function evaluateMorphStep(
  steps: readonly CodeMorphStep[],
  frame: number,
): {
  readonly title?: string;
  readonly lines: readonly MorphVisualLine[];
  readonly totalRows: number;
  readonly hasHighlight: boolean;
} {
  if (steps.length === 0) {
    return { lines: [], totalRows: 1, hasHighlight: false };
  }
  const DEFAULT_HOLD = 45;
  const DEFAULT_TRANSITION = 24;

  let cursor = 0;
  for (let idx = 0; idx < steps.length; idx += 1) {
    const step = steps[idx]!;
    const hold = Math.max(1, step.holdFrames ?? DEFAULT_HOLD);
    const trans =
      idx < steps.length - 1 ? Math.max(1, step.transitionFrames ?? DEFAULT_TRANSITION) : 0;

    if (frame < cursor + hold || idx === steps.length - 1) {
      const rawLines = step.source.split("\n");
      const hl = buildHighlightSet(step.highlight);
      return {
        ...(step.title !== undefined ? { title: step.title } : {}),
        lines: rawLines.map((text, r) => ({
          key: `s${idx}-r${r}`,
          text,
          displayLineNumber: r + 1,
          yRow: r,
          xOffsetPx: 0,
          opacity: 1,
          kind: "stay",
          highlighted: hl.has(r + 1),
        })),
        totalRows: Math.max(1, rawLines.length),
        hasHighlight: hl.size > 0,
      };
    }

    if (frame < cursor + hold + trans) {
      const next = steps[idx + 1]!;
      const progress = easeInOutCubic((frame - (cursor + hold)) / trans);
      const fromLines = step.source.split("\n");
      const toLines = next.source.split("\n");
      const pairs = pairLinesLcs(fromLines, toLines);
      const matchedFrom = new Set(pairs.map((p) => p.fromIdx));
      const matchedTo = new Set(pairs.map((p) => p.toIdx));
      const hlTo = buildHighlightSet(next.highlight);

      const out: MorphVisualLine[] = [];
      for (const p of pairs) {
        out.push({
          key: `m-${idx}-${p.fromIdx}-${p.toIdx}`,
          text: toLines[p.toIdx]!,
          displayLineNumber: p.toIdx + 1,
          yRow: p.fromIdx + (p.toIdx - p.fromIdx) * progress,
          xOffsetPx: 0,
          opacity: 1,
          kind: "stay",
          highlighted: hlTo.has(p.toIdx + 1),
        });
      }
      for (let fIdx = 0; fIdx < fromLines.length; fIdx += 1) {
        if (matchedFrom.has(fIdx)) continue;
        const fadeOut = Math.max(0, 1 - progress * 1.6);
        if (fadeOut > 0.01) {
          out.push({
            key: `rm-${idx}-${fIdx}`,
            text: fromLines[fIdx]!,
            displayLineNumber: fIdx + 1,
            yRow: fIdx,
            xOffsetPx: -18 * progress,
            opacity: fadeOut,
            kind: "remove",
            highlighted: false,
          });
        }
      }
      for (let tIdx = 0; tIdx < toLines.length; tIdx += 1) {
        if (matchedTo.has(tIdx)) continue;
        const fadeIn = Math.max(0, Math.min(1, (progress - 0.25) / 0.75));
        if (fadeIn > 0.01) {
          out.push({
            key: `ad-${idx}-${tIdx}`,
            text: toLines[tIdx]!,
            displayLineNumber: tIdx + 1,
            yRow: tIdx,
            xOffsetPx: 18 * (1 - fadeIn),
            opacity: fadeIn,
            kind: "add",
            highlighted: hlTo.has(tIdx + 1),
          });
        }
      }

      const activeTitle = progress >= 0.5 ? (next.title ?? step.title) : (step.title ?? next.title);
      return {
        ...(activeTitle !== undefined ? { title: activeTitle } : {}),
        lines: out,
        totalRows: Math.max(1, fromLines.length, toLines.length),
        hasHighlight: hlTo.size > 0,
      };
    }

    cursor += hold + trans;
  }

  return { lines: [], totalRows: 1, hasHighlight: false };
}

/* ----------------------------------------------------- shared chrome / UI */

function renderWindowChrome(
  theme: CodeSkinTheme,
  title: string,
  badge: string,
  compact: boolean,
): ReactNode {
  if (theme.chromeStyle === "none") return null;
  const headerHeight = compact ? 26 : 44;
  const dotSize = compact ? 8 : 12;

  const leftControl =
    theme.chromeStyle === "macos"
      ? createElement(
          "div",
          { style: { display: "flex", alignItems: "center", gap: compact ? 5 : 8 } },
          createElement("span", {
            style: {
              width: dotSize,
              height: dotSize,
              borderRadius: "50%",
              backgroundColor: "#ff5f56",
            },
          }),
          createElement("span", {
            style: {
              width: dotSize,
              height: dotSize,
              borderRadius: "50%",
              backgroundColor: "#ffbd2e",
            },
          }),
          createElement("span", {
            style: {
              width: dotSize,
              height: dotSize,
              borderRadius: "50%",
              backgroundColor: "#27c93f",
            },
          }),
        )
      : theme.chromeStyle === "brutalist"
        ? createElement(
            "span",
            {
              style: {
                fontFamily: LOCKED_SANS,
                fontWeight: 700,
                fontSize: compact ? 10 : 12,
                color: "#111111",
                letterSpacing: "0.08em",
                textTransform: "uppercase",
              },
            },
            "● LIVE",
          )
        : createElement("span", {
            style: {
              width: compact ? 8 : 10,
              height: compact ? 8 : 10,
              backgroundColor: theme.accent,
              display: "inline-block",
            },
          });

  return createElement(
    "div",
    {
      style: {
        height: headerHeight,
        backgroundColor: theme.headerBg,
        borderBottom: theme.border,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: compact ? "0 10px" : "0 18px",
        flexShrink: 0,
      },
    },
    leftControl,
    createElement(
      "div",
      {
        style: {
          fontFamily: LOCKED_SANS,
          fontSize: compact ? 11 : 13,
          fontWeight: 700,
          color: theme.text,
          opacity: 0.88,
          letterSpacing: "0.01em",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          maxWidth: "60%",
        },
      },
      title,
    ),
    createElement(
      "span",
      {
        style: {
          fontFamily: LOCKED_MONO,
          fontSize: compact ? 9 : 11,
          fontWeight: 700,
          color: theme.isLight ? theme.text : theme.accent,
          backgroundColor: theme.isLight ? "rgba(15,23,42,0.06)" : "rgba(56,189,248,0.12)",
          borderRadius: 4,
          padding: compact ? "1px 5px" : "3px 8px",
          textTransform: "uppercase",
          letterSpacing: "0.06em",
        },
      },
      badge,
    ),
  );
}

/** Deterministic CJK-aware text width estimate to keep callouts inside safe margins. */
function estimateTextWidthPx(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 0x2e80 ? 1.05 : 0.58;
  }
  return Math.ceil(units * fontSize);
}

function renderCalloutBubble(
  callout: CodeCallout,
  theme: CodeSkinTheme,
  lineHeightPx: number,
  windowWidth: number,
  windowHeight: number,
  bodyPadTop: number,
): ReactNode {
  const fontSize = windowWidth <= 420 ? 11 : 15;
  const maxW = Math.min(340, Math.floor(windowWidth * 0.36));
  const estW = Math.min(maxW, Math.max(140, estimateTextWidthPx(callout.text, fontSize) + 28));
  const anchorY = bodyPadTop + (callout.line - 1) * lineHeightPx;
  const clampedTop = Math.max(12, Math.min(windowHeight - 76, anchorY));

  const placeBottom = callout.placement === "bottom" || windowWidth < 520;
  const style: CSSProperties = placeBottom
    ? {
        position: "absolute",
        left: 24,
        right: 24,
        bottom: 16,
        backgroundColor: theme.calloutBg,
        color: theme.calloutText,
        border: theme.calloutBorder,
        borderRadius: 10,
        padding: "10px 14px",
        fontFamily: LOCKED_SANS,
        fontSize,
        lineHeight: 1.4,
        boxShadow: "0 12px 32px rgba(0,0,0,0.35)",
      }
    : {
        position: "absolute",
        right: 24,
        top: clampedTop,
        width: estW,
        backgroundColor: theme.calloutBg,
        color: theme.calloutText,
        border: theme.calloutBorder,
        borderRadius: 10,
        padding: "10px 14px",
        fontFamily: LOCKED_SANS,
        fontSize,
        lineHeight: 1.4,
        boxShadow: "0 12px 32px rgba(0,0,0,0.35)",
      };

  return createElement(
    "div",
    { key: "code-callout", style },
    createElement(
      "div",
      {
        style: {
          display: "flex",
          alignItems: "center",
          gap: 6,
          marginBottom: 4,
          fontFamily: LOCKED_MONO,
          fontSize: Math.max(10, fontSize - 3),
          fontWeight: 700,
          color: theme.accent,
        },
      },
      `● LINE ${callout.line}`,
    ),
    callout.text,
  );
}

function renderTokenizedSpans(line: string, language: string, theme: CodeSkinTheme): ReactNode[] {
  return tokenizeCodeLine(line, language).map((seg, i) =>
    createElement(
      "span",
      seg.kind === "plain"
        ? { key: i }
        : {
            key: i,
            style: {
              color: theme.tokens[seg.kind],
              ...(seg.kind === "com" ? { fontStyle: "italic" } : {}),
            },
          },
      seg.text,
    ),
  );
}

/* ----------------------------------------------------- stage + code render */

function stageBackdrop(
  width: number,
  height: number,
  theme: CodeSkinTheme,
  backgroundOverride: string | undefined,
  compact: boolean,
  child: ReactNode,
): ReactNode {
  const padX = compact ? 8 : Math.round(width * 0.065);
  const padY = compact ? 8 : Math.round(height * 0.075);

  const overlays: ReactNode[] = [];
  if (theme.stageGridColor !== undefined && !compact) {
    overlays.push(
      createElement("div", {
        key: "stage-grid",
        style: {
          position: "absolute",
          inset: 0,
          backgroundImage: `linear-gradient(${theme.stageGridColor} 1px, transparent 1px), linear-gradient(90deg, ${theme.stageGridColor} 1px, transparent 1px)`,
          backgroundSize: "56px 56px",
          pointerEvents: "none",
        },
      }),
    );
  }
  if (theme.glowA !== undefined && !compact) {
    overlays.push(
      createElement("div", {
        key: "stage-glow-a",
        style: {
          position: "absolute",
          width: Math.round(width * 0.55),
          height: Math.round(width * 0.55),
          left: -Math.round(width * 0.12),
          top: -Math.round(height * 0.25),
          borderRadius: "50%",
          background: `radial-gradient(circle, ${theme.glowA} 0%, transparent 70%)`,
          pointerEvents: "none",
        },
      }),
    );
  }
  if (theme.glowB !== undefined && !compact) {
    overlays.push(
      createElement("div", {
        key: "stage-glow-b",
        style: {
          position: "absolute",
          width: Math.round(width * 0.5),
          height: Math.round(width * 0.5),
          right: -Math.round(width * 0.1),
          bottom: -Math.round(height * 0.28),
          borderRadius: "50%",
          background: `radial-gradient(circle, ${theme.glowB} 0%, transparent 70%)`,
          pointerEvents: "none",
        },
      }),
    );
  }

  return createElement(
    "div",
    {
      style: {
        position: "relative",
        width,
        height,
        boxSizing: "border-box",
        overflow: "hidden",
        background: backgroundOverride ?? theme.stageBackground,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: theme.chromeStyle === "none" ? 0 : `${padY}px ${padX}px`,
      },
    },
    ...overlays,
    child,
  );
}

/** Editor-grade `content.code` renderer (plain / typing / diff / morph). */
export function renderEnhancedCode(props: CodeComponentProps, frame: number): ReactNode {
  const skin: ContentCodeSkin = props.skin ?? "dark-2026";
  const theme = CODE_SKIN_THEMES[skin];
  const compact = props.width <= 420 || props.height <= 280;
  const fontSize = props.fontSize ?? (compact ? 14 : 20);
  const lineHeight = 1.58;
  const lineHeightPx = fontSize * lineHeight;
  const mode = props.mode ?? "plain";
  const dimUnfocused = props.dimUnfocused !== false;

  const winW =
    theme.chromeStyle === "none"
      ? props.width
      : props.width - (compact ? 16 : Math.round(props.width * 0.13));
  const winH =
    theme.chromeStyle === "none"
      ? props.height
      : props.height - (compact ? 16 : Math.round(props.height * 0.15));
  const bodyPadY = compact ? 8 : 22;
  const bodyPadX = compact ? 10 : 24;

  let activeTitle =
    props.title ??
    `${props.language}.${props.language === "typescript" ? "ts" : props.language === "python" ? "py" : "code"}`;
  let bodyContent: ReactNode;
  let focusCenterRow: number | null = null;

  if (mode === "morph" && props.steps !== undefined && props.steps.length > 0) {
    const evaluated = evaluateMorphStep(props.steps, frame);
    if (evaluated.title !== undefined) activeTitle = evaluated.title;
    const focusedRows = evaluated.lines.filter((l) => l.highlighted).map((l) => l.yRow);
    if (focusedRows.length > 0) {
      focusCenterRow = (Math.min(...focusedRows) + Math.max(...focusedRows)) / 2;
    }

    bodyContent = createElement(
      "div",
      {
        style: {
          position: "relative",
          height: evaluated.totalRows * lineHeightPx + 8,
          width: "100%",
        },
      },
      ...evaluated.lines.map((line) => {
        const bg =
          line.kind === "add"
            ? theme.diffAddBg
            : line.kind === "remove"
              ? theme.diffRemoveBg
              : line.highlighted
                ? theme.highlightBg
                : "transparent";
        const borderLeft = line.highlighted
          ? `3px solid ${theme.highlightBorder}`
          : line.kind === "add"
            ? `3px solid ${theme.diffAddText}`
            : line.kind === "remove"
              ? `3px solid ${theme.diffRemoveText}`
              : "3px solid transparent";
        const rowOpacity =
          line.opacity * (evaluated.hasHighlight && dimUnfocused && !line.highlighted ? 0.36 : 1);

        return createElement(
          "div",
          {
            key: line.key,
            style: {
              position: "absolute",
              left: 0,
              right: 0,
              top: 0,
              height: lineHeightPx,
              display: "flex",
              alignItems: "center",
              whiteSpace: "pre",
              backgroundColor: bg,
              borderLeft,
              borderRadius: 4,
              paddingLeft: 10,
              paddingRight: 10,
              transform: `translate3d(${line.xOffsetPx.toFixed(1)}px, ${(line.yRow * lineHeightPx).toFixed(1)}px, 0)`,
              opacity: rowOpacity,
            },
          },
          createElement(
            "span",
            {
              style: {
                color: theme.gutter,
                width: compact ? 22 : 34,
                textAlign: "right",
                marginRight: compact ? 10 : 18,
                userSelect: "none",
                flexShrink: 0,
              },
            },
            String(line.displayLineNumber),
          ),
          ...renderTokenizedSpans(line.text, props.language, theme),
        );
      }),
    );
  } else if (mode === "diff" && props.diff !== undefined) {
    bodyContent = createElement(
      "div",
      { style: { width: "100%" } },
      ...props.diff.map((line: CodeDiffLine, index: number) => {
        const bg =
          line.kind === "add"
            ? theme.diffAddBg
            : line.kind === "remove"
              ? theme.diffRemoveBg
              : "transparent";
        const markerColor =
          line.kind === "add"
            ? theme.diffAddText
            : line.kind === "remove"
              ? theme.diffRemoveText
              : theme.gutter;
        const borderLeft =
          line.kind === "add"
            ? `3px solid ${theme.diffAddText}`
            : line.kind === "remove"
              ? `3px solid ${theme.diffRemoveText}`
              : "3px solid transparent";
        const marker = line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " ";
        return createElement(
          "div",
          {
            key: index,
            style: {
              whiteSpace: "pre",
              backgroundColor: bg,
              borderLeft,
              borderRadius: 4,
              padding: "1px 10px",
              display: "flex",
              alignItems: "center",
              opacity: line.kind === "remove" ? 0.85 : 1,
            },
          },
          createElement(
            "span",
            {
              style: {
                color: markerColor,
                fontWeight: 700,
                width: 22,
                flexShrink: 0,
                userSelect: "none",
              },
            },
            marker,
          ),
          ...renderTokenizedSpans(line.text, props.language, theme),
        );
      }),
    );
  } else {
    const allLines = props.source.split("\n");
    const range = props.lineRange;
    const start = range === undefined ? 0 : Math.max(0, range.start - 1);
    const end = range === undefined ? allLines.length : Math.min(allLines.length, range.end);
    let lines = allLines.slice(start, end);
    let cursorLineIndex = -1;

    if (mode === "typing") {
      const rate = props.typingRate ?? 2;
      const revealed = Math.max(0, Math.floor(frame * rate));
      let remaining = revealed;
      lines = lines.map((line, idx) => {
        if (remaining <= 0) return "";
        if (remaining >= line.length) {
          remaining -= line.length;
          if (remaining === 0) cursorLineIndex = idx;
          return line;
        }
        const shown = line.slice(0, remaining);
        cursorLineIndex = idx;
        remaining = 0;
        return shown;
      });
    }

    const highlightSet = buildHighlightSet(props.highlight);
    const hasHighlight = highlightSet.size > 0;
    if (hasHighlight) {
      const indices: number[] = [];
      lines.forEach((_, idx) => {
        if (highlightSet.has(start + idx + 1)) indices.push(idx);
      });
      if (indices.length > 0) {
        focusCenterRow = (Math.min(...indices) + Math.max(...indices)) / 2;
      }
    }

    const cursorVisible = mode === "typing" && Math.floor(frame / 12) % 2 === 0;
    bodyContent = createElement(
      "div",
      { style: { width: "100%" } },
      ...lines.map((line, index) => {
        const lineNumber = start + index + 1;
        const highlighted = highlightSet.has(lineNumber);
        const dimmed = hasHighlight && dimUnfocused && !highlighted;
        return createElement(
          "div",
          {
            key: index,
            style: {
              whiteSpace: "pre",
              backgroundColor: highlighted ? theme.highlightBg : "transparent",
              borderLeft: highlighted
                ? `3px solid ${theme.highlightBorder}`
                : "3px solid transparent",
              borderRadius: 4,
              padding: "1px 10px",
              display: "flex",
              alignItems: "center",
              opacity: dimmed ? 0.36 : 1,
            },
          },
          createElement(
            "span",
            {
              style: {
                color: highlighted ? theme.accent : theme.gutter,
                width: compact ? 22 : 34,
                textAlign: "right",
                marginRight: compact ? 10 : 18,
                userSelect: "none",
                flexShrink: 0,
              },
            },
            String(lineNumber),
          ),
          ...renderTokenizedSpans(line, props.language, theme),
          cursorVisible && index === cursorLineIndex
            ? createElement("span", {
                key: "cursor",
                style: {
                  display: "inline-block",
                  width: Math.max(2, Math.round(fontSize * 0.11)),
                  height: Math.round(fontSize * 1.1),
                  backgroundColor: theme.accent,
                  marginLeft: 2,
                },
              })
            : null,
        );
      }),
    );
  }

  // Semantic Focus Auto-Zoom: deterministically centers & zooms onto focus lines
  let codeTransform: string | undefined;
  if (props.autoFocusZoom === true && focusCenterRow !== null && !compact) {
    const headerH = theme.chromeStyle === "none" ? 0 : 44;
    const viewportBodyH = Math.max(120, winH - headerH - bodyPadY * 2);
    const targetY = (focusCenterRow + 0.5) * lineHeightPx;
    const zoom = 1.18;
    const desiredShiftY = viewportBodyH / 2 - targetY;
    const clampedShiftY = Math.max(
      -viewportBodyH * 0.35,
      Math.min(viewportBodyH * 0.25, desiredShiftY),
    );
    codeTransform = `translateY(${clampedShiftY.toFixed(1)}px) scale(${zoom})`;
  }

  const windowNode = createElement(
    "div",
    {
      style: {
        position: "relative",
        width: winW,
        height: winH,
        backgroundColor: theme.windowBg,
        border: theme.border,
        borderRadius: theme.borderRadius,
        boxShadow: theme.shadow,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      },
    },
    renderWindowChrome(theme, activeTitle, props.language, compact),
    createElement(
      "pre",
      {
        style: {
          position: "relative",
          margin: 0,
          flex: 1,
          boxSizing: "border-box",
          overflow: "hidden",
          color: theme.text,
          fontFamily: LOCKED_MONO,
          fontSize: `${fontSize}px`,
          lineHeight,
          padding: `${bodyPadY}px ${bodyPadX}px`,
        },
      },
      createElement(
        "code",
        {
          style: {
            display: "block",
            transformOrigin: "left center",
            ...(codeTransform !== undefined ? { transform: codeTransform } : {}),
          },
        },
        bodyContent,
      ),
      props.callout !== undefined
        ? renderCalloutBubble(props.callout, theme, lineHeightPx, winW, winH, bodyPadY)
        : null,
    ),
  );

  return stageBackdrop(props.width, props.height, theme, props.background, compact, windowNode);
}

/* ----------------------------------------------------- terminal renderer */

/** Editor-grade `content.terminal` renderer (multi-skin + staggered output). */
export function renderEnhancedTerminal(props: TerminalReplayProps, frame: number): ReactNode {
  const skin: ContentCodeSkin = props.skin ?? "apple-terminal-pro";
  const theme = CODE_SKIN_THEMES[skin];
  const compact = props.width <= 420 || props.height <= 280;
  const fontSize = props.fontSize ?? (compact ? 14 : 19);
  const prompt = props.prompt ?? "$";
  const rate = Math.max(0.5, props.typingRate ?? 4);
  const title = props.title ?? "zsh — terminal";

  const winW =
    theme.chromeStyle === "none"
      ? props.width
      : props.width - (compact ? 16 : Math.round(props.width * 0.13));
  const winH =
    theme.chromeStyle === "none"
      ? props.height
      : props.height - (compact ? 16 : Math.round(props.height * 0.15));

  const blocks: ReactNode[] = [];
  let charClock = 0;
  const totalChars = Math.max(0, Math.floor(frame * rate));
  const cursorBlink = Math.floor(frame / 12) % 2 === 0;

  props.entries.forEach((entry, index) => {
    const cmdStart = charClock;
    const revealedCmdChars = Math.max(0, Math.min(entry.command.length, totalChars - cmdStart));
    const typedCmd = entry.command.slice(0, revealedCmdChars);
    const isTypingThisCmd = totalChars >= cmdStart && totalChars < cmdStart + entry.command.length;
    charClock += entry.command.length + 4;

    blocks.push(
      createElement(
        "div",
        {
          key: `cmd-${index}`,
          style: {
            whiteSpace: "pre-wrap",
            display: "flex",
            alignItems: "baseline",
            gap: 8,
            marginBottom: compact ? 4 : 8,
          },
        },
        createElement("span", { style: { color: theme.promptColor, fontWeight: 700 } }, prompt),
        createElement(
          "span",
          { style: { color: theme.text, fontWeight: 600 } },
          typedCmd,
          isTypingThisCmd && cursorBlink
            ? createElement("span", {
                style: {
                  display: "inline-block",
                  width: Math.max(6, Math.round(fontSize * 0.5)),
                  height: Math.round(fontSize * 1.05),
                  backgroundColor: theme.promptColor,
                  marginLeft: 2,
                  verticalAlign: "text-bottom",
                },
              })
            : null,
        ),
      ),
    );

    if (entry.output.length > 0) {
      const outLines = entry.output.split("\n");
      const outNodes = outLines.map((line, lineIdx) => {
        const isPass = /^\s*[✓✔]|passed/i.test(line);
        const isFail = /^\s*[✗✘]|error|fail/i.test(line);
        const color = isPass ? theme.diffAddText : isFail ? theme.diffRemoveText : theme.text;
        return createElement(
          "div",
          {
            key: `o-${lineIdx}`,
            style: {
              whiteSpace: "pre-wrap",
              color,
              opacity: isPass || isFail ? 0.98 : 0.78,
              paddingLeft: compact ? 4 : 12,
            },
          },
          line,
        );
      });
      blocks.push(
        createElement(
          "div",
          { key: `out-${index}`, style: { marginBottom: compact ? 4 : 8 } },
          ...outNodes,
        ),
      );
    }

    const failed = entry.exitCode !== 0;
    blocks.push(
      createElement(
        "div",
        {
          key: `exit-${index}`,
          style: {
            display: "inline-block",
            fontSize: Math.max(10, fontSize - 3),
            fontWeight: 700,
            color: failed ? theme.diffRemoveText : theme.diffAddText,
            backgroundColor: failed ? theme.diffRemoveBg : theme.diffAddBg,
            borderRadius: 4,
            padding: "1px 8px",
            marginBottom: compact ? 6 : 14,
          },
        },
        `[exit ${entry.exitCode}]`,
      ),
    );

    charClock += Math.ceil(entry.output.length / 4);
  });

  const windowNode = createElement(
    "div",
    {
      style: {
        position: "relative",
        width: winW,
        height: winH,
        backgroundColor: theme.windowBg,
        border: theme.border,
        borderRadius: theme.borderRadius,
        boxShadow: theme.shadow,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      },
    },
    renderWindowChrome(theme, title, "cli", compact),
    createElement(
      "pre",
      {
        style: {
          margin: 0,
          flex: 1,
          boxSizing: "border-box",
          overflow: "hidden",
          color: theme.text,
          fontFamily: LOCKED_MONO,
          fontSize: `${fontSize}px`,
          lineHeight: 1.6,
          padding: compact ? "8px 10px" : "22px 26px",
        },
      },
      ...blocks,
    ),
  );

  return stageBackdrop(props.width, props.height, theme, props.background, compact, windowNode);
}
