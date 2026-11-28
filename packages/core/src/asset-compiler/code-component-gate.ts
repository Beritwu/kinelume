// M4-02 Sandboxed `kind: "component"` code pack gate — static security audit.
//
// `@motion/core` is deliberately browser-pure: it must not pull Node-only
// dependencies (including the TypeScript compiler) into the render bundle. This
// module therefore implements a zero-dependency, token-aware structural scanner
// instead of `ts.createSourceFile`. It is a lexical *and* structural gate:
//
//   1. A precise tokenizer strips whitespace, line/block comments, string
//      literals, template-literal text and regular-expression literals, while
//      still tokenizing the expressions embedded in template `${ ... }`.
//   2. A structural pass over the token stream resolves identifier references,
//      member expressions (`Math.random`), constructor expressions
//      (`new Date`), dynamic imports (`import(...)`) and computed member
//      accesses (`globalThis["eval"]`, `window["fetch"]`, `"ev" + "al"`).
//
// The gate fails closed: any forbidden construct produces a structured
// `CodeComponentViolation` with an exact 1-based line/column, a stable rule id,
// a diagnostic message and the offending source line as `snippet`.
//
// Nothing here executes the component source. It is a pure string → report
// function, safe to run in the browser, in a worker or in Node.

/** Stable rule ids for every rejected construct family. */
export type CodeComponentRule =
  | "non-deterministic-api"
  | "network-api"
  | "dynamic-code"
  | "storage-api"
  | "sandbox-escape"
  | "obfuscated-access";

/** One rejected construct with an exact 1-based source location. */
export interface CodeComponentViolation {
  /** 1-based line number of the offending construct. */
  readonly line: number;
  /** 1-based column number of the offending construct. */
  readonly column: number;
  readonly rule: CodeComponentRule;
  readonly message: string;
  /** The trimmed source line containing the construct (bounded for transport). */
  readonly snippet: string;
}

/** Result of auditing a single code-component source module. */
export interface CodeComponentAuditResult {
  /** True only when zero violations were found. */
  readonly passed: boolean;
  readonly violations: readonly CodeComponentViolation[];
  /** Number of lexical tokens inspected (diagnostic only). */
  readonly tokenCount: number;
  /** UTF-16 length of the audited source (diagnostic only). */
  readonly sourceLength: number;
}

/** The frame-deterministic PRNG handed to a sandboxed code component. */
export interface SandboxedCodeComponentRng {
  /** Next deterministic sample in the half-open interval `[0, 1)`. */
  next(): number;
  /** Next deterministic integer in the closed interval `[min, max]`. */
  nextInt(min: number, max: number): number;
}

/**
 * The complete, frame-pure context a sandboxed code component may read.
 *
 * A component is a pure function of this context: it must never reach for wall
 * clock, unseeded randomness, the network, browser storage or global state.
 * `rng` is re-seeded from `(seed, frame)` on every seek, so rendering is
 * independent of seek order.
 */
export interface SandboxedCodeComponentContext<P = Readonly<Record<string, unknown>>> {
  /** The exact integer frame being rendered. */
  readonly frame: number;
  /** Fixed playback rate. */
  readonly fps: number;
  /** Output width in pixels. */
  readonly width: number;
  /** Output height in pixels. */
  readonly height: number;
  /** The explicit render seed. */
  readonly seed: string | number;
  /** Frame-stable deterministic PRNG. */
  readonly rng: SandboxedCodeComponentRng;
  /** Opaque authored parameters, serialized verbatim into the host document. */
  readonly params: P;
  /** Local content-addressed assets (data URLs keyed by asset id). */
  readonly assets: Readonly<Record<string, string>>;
}

/* ------------------------------------------------------------ tokenizer */

type TokenType = "ident" | "number" | "string" | "template" | "regex" | "punct";

interface Token {
  readonly type: TokenType;
  /** Decoded content for strings; the literal text for identifiers/punct. */
  readonly value: string;
  readonly raw: string;
  /** 1-based line. */
  readonly line: number;
  /** 1-based column. */
  readonly column: number;
  readonly start: number;
}

const IDENT_START_RE = /[A-Za-z_$]/;
const IDENT_PART_RE = /[A-Za-z0-9_$]/;

const REGEX_PRECEDING_KEYWORDS: ReadonlySet<string> = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);

const NUMBER_RE =
  /^(?:0[xX][0-9a-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE][+-]?\d+)?n?)/;

const THREE_CHAR_PUNCT: ReadonlySet<string> = new Set([
  "===",
  "!==",
  ">>>",
  "**=",
  "<<=",
  ">>=",
  "...",
  "&&=",
  "||=",
  "??=",
]);

const TWO_CHAR_PUNCT: ReadonlySet<string> = new Set([
  "?.",
  "??",
  "=>",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "++",
  "--",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "<<",
  ">>",
  "**",
  "&=",
  "|=",
  "^=",
  "?.",
]);

interface TokenizeResult {
  readonly tokens: readonly Token[];
}

/**
 * Tokenize JavaScript/TypeScript source into a comment/string/regex-free token
 * stream. Template-literal text is skipped, but `${ ... }` expression regions
 * are tokenized so embedded calls cannot hide from the gate.
 */
function tokenize(source: string): TokenizeResult {
  const tokens: Token[] = [];
  const length = source.length;
  let index = 0;
  let line = 1;
  let column = 1;
  let lastSignificant: Token | undefined;
  let braceDepth = 0;
  /** Brace depth at which each open `${ ... }` expression started. */
  const templateExpressions: number[] = [];
  /** Token representing each currently-open template literal. */
  const templateTokens: Token[] = [];

  const advance = (): void => {
    if (source[index] === "\n") {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
    index += 1;
  };

  const push = (type: TokenType, value: string, raw: string): Token => {
    const token: Token = { type, value, raw, line, column, start: index };
    tokens.push(token);
    lastSignificant = token;
    return token;
  };

  const decodeEscape = (escape: string): string => {
    switch (escape) {
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      case "b":
        return "\b";
      case "f":
        return "\f";
      case "v":
        return "\v";
      case "0":
        return "\0";
      default:
        return escape;
    }
  };

  const readString = (quote: string): void => {
    const start = index;
    const startLine = line;
    const startColumn = column;
    advance(); // opening quote
    let value = "";
    while (index < length) {
      const char = source[index];
      if (char === "\\") {
        advance();
        if (index >= length) break;
        const escape = source[index]!;
        if (escape === "x") {
          advance();
          const hex = source.slice(index, index + 2);
          if (/^[0-9a-fA-F]{2}$/.test(hex)) {
            value += String.fromCharCode(Number.parseInt(hex, 16));
            advance();
            advance();
          } else {
            value += "x";
          }
          continue;
        }
        if (escape === "u") {
          advance();
          if (source[index] === "{") {
            const close = source.indexOf("}", index + 1);
            const hex = close === -1 ? "" : source.slice(index + 1, close);
            if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
              const codePoint = Number.parseInt(hex, 16);
              value += String.fromCodePoint(codePoint);
              while (index <= close) advance();
            } else {
              value += "u";
            }
            continue;
          }
          const hex = source.slice(index, index + 4);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            value += String.fromCharCode(Number.parseInt(hex, 16));
            advance();
            advance();
            advance();
            advance();
          } else {
            value += "u";
          }
          continue;
        }
        value += decodeEscape(escape);
        advance();
        continue;
      }
      if (char === quote) {
        advance();
        break;
      }
      if (char === "\n") break; // unterminated; stay fail-safe
      value += char;
      advance();
    }
    const token: Token = {
      type: "string",
      value,
      raw: source.slice(start, index),
      line: startLine,
      column: startColumn,
      start,
    };
    tokens.push(token);
    lastSignificant = token;
  };

  const readRegex = (): void => {
    const start = index;
    const startLine = line;
    const startColumn = column;
    advance(); // opening slash
    let inClass = false;
    while (index < length) {
      const char = source[index];
      if (char === "\\") {
        advance();
        if (index < length) advance();
        continue;
      }
      if (char === "\n") break;
      if (char === "[") inClass = true;
      else if (char === "]") inClass = false;
      else if (char === "/" && !inClass) {
        advance();
        break;
      }
      advance();
    }
    while (index < length && IDENT_PART_RE.test(source[index]!)) advance();
    const token: Token = {
      type: "regex",
      value: source.slice(start, index),
      raw: source.slice(start, index),
      line: startLine,
      column: startColumn,
      start,
    };
    tokens.push(token);
    lastSignificant = token;
  };

  const readNumber = (): void => {
    const start = index;
    const startLine = line;
    const startColumn = column;
    const match = NUMBER_RE.exec(source.slice(index));
    const consumed = match === null ? 1 : Math.max(1, match[0].length);
    for (let step = 0; step < consumed; step += 1) advance();
    const token: Token = {
      type: "number",
      value: source.slice(start, index),
      raw: source.slice(start, index),
      line: startLine,
      column: startColumn,
      start,
    };
    tokens.push(token);
    lastSignificant = token;
  };

  const readIdent = (): void => {
    const start = index;
    const startLine = line;
    const startColumn = column;
    while (index < length && IDENT_PART_RE.test(source[index]!)) advance();
    const token: Token = {
      type: "ident",
      value: source.slice(start, index),
      raw: source.slice(start, index),
      line: startLine,
      column: startColumn,
      start,
    };
    tokens.push(token);
    lastSignificant = token;
  };

  /**
   * Consume template-literal text starting just after a backtick or a closing
   * `${ ... }`. Returns `"done"` at the closing backtick and `"expr"` when a
   * `${` expression begins (the caller pushes a marker and keeps tokenizing).
   */
  const consumeTemplateChunk = (): "done" | "expr" | "eof" => {
    while (index < length) {
      const char = source[index];
      if (char === "\\") {
        advance();
        if (index < length) advance();
        continue;
      }
      if (char === "`") {
        advance();
        return "done";
      }
      if (char === "$" && source[index + 1] === "{") {
        advance();
        advance();
        return "expr";
      }
      advance();
    }
    return "eof";
  };

  const readPunct = (): void => {
    const start = index;
    const startLine = line;
    const startColumn = column;
    const three = source.slice(index, index + 3);
    const two = source.slice(index, index + 2);
    let value: string;
    if (THREE_CHAR_PUNCT.has(three)) {
      value = three;
    } else if (TWO_CHAR_PUNCT.has(two)) {
      value = two;
    } else {
      value = source[index]!;
    }
    for (let step = 0; step < value.length; step += 1) advance();
    const token: Token = {
      type: "punct",
      value,
      raw: source.slice(start, index),
      line: startLine,
      column: startColumn,
      start,
    };
    tokens.push(token);
    lastSignificant = token;
  };

  const regexAllowed = (): boolean => {
    const previous = lastSignificant;
    if (previous === undefined) return true;
    if (previous.type === "number" || previous.type === "string" || previous.type === "regex") {
      return false;
    }
    if (previous.type === "template") return false;
    if (previous.type === "ident") return REGEX_PRECEDING_KEYWORDS.has(previous.value);
    if (previous.type === "punct") {
      return previous.value !== ")" && previous.value !== "]" && previous.value !== "}";
    }
    return true;
  };

  // A leading shebang is not part of the token stream.
  if (source.startsWith("#!")) {
    while (index < length && source[index] !== "\n") advance();
  }

  while (index < length) {
    const char = source[index]!;

    if (char === " " || char === "\t" || char === "\r" || char === "\n") {
      advance();
      continue;
    }
    if (char === "/" && source[index + 1] === "/") {
      while (index < length && source[index] !== "\n") advance();
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      advance();
      advance();
      while (index < length && !(source[index] === "*" && source[index + 1] === "/")) advance();
      if (index < length) {
        advance();
        advance();
      }
      continue;
    }
    if (char === '"' || char === "'") {
      readString(char);
      continue;
    }
    if (char === "`") {
      const templateToken = push("template", "", "`");
      templateTokens.push(templateToken);
      advance();
      const state = consumeTemplateChunk();
      if (state === "expr") {
        templateExpressions.push(braceDepth);
        lastSignificant = undefined;
      } else if (state === "done") {
        templateTokens.pop();
        lastSignificant = templateToken;
      }
      continue;
    }
    if (char === "/") {
      if (regexAllowed()) {
        readRegex();
      } else {
        readPunct();
      }
      continue;
    }
    if (IDENT_START_RE.test(char)) {
      readIdent();
      continue;
    }
    if ((char >= "0" && char <= "9") || (char === "." && /[0-9]/.test(source[index + 1] ?? ""))) {
      readNumber();
      continue;
    }
    if (char === "{") {
      braceDepth += 1;
      readPunct();
      continue;
    }
    if (char === "}") {
      const openExpression = templateExpressions[templateExpressions.length - 1];
      if (openExpression !== undefined && braceDepth === openExpression) {
        templateExpressions.pop();
        advance(); // closing `}`
        const state = consumeTemplateChunk();
        if (state === "expr") {
          templateExpressions.push(braceDepth);
          lastSignificant = undefined;
        } else if (state === "done") {
          const templateToken = templateTokens.pop();
          lastSignificant = templateToken ?? lastSignificant;
        }
        continue;
      }
      if (braceDepth > 0) braceDepth -= 1;
      readPunct();
      continue;
    }
    readPunct();
  }

  return { tokens };
}

/* ------------------------------------------------------------ rule tables */

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set([
  "globalThis",
  "window",
  "self",
  "global",
  "this",
  "frames",
  "parent",
  "top",
]);

const DETERMINISTIC_MEMBERS: ReadonlySet<string> = new Set([
  "random",
  "now",
  "getRandomValues",
  "randomUUID",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "setTimeout",
  "setInterval",
  "setImmediate",
]);

const NETWORK_MEMBERS: ReadonlySet<string> = new Set([
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "sendBeacon",
]);

const DYNAMIC_CODE_MEMBERS: ReadonlySet<string> = new Set([
  "eval",
  "Function",
  "importScripts",
  "import",
  "constructor",
]);

const STORAGE_MEMBERS: ReadonlySet<string> = new Set([
  "cookie",
  "localStorage",
  "sessionStorage",
  "indexedDB",
]);

const ESCAPE_MEMBERS: ReadonlySet<string> = new Set([
  "open",
  "process",
  "require",
  "child_process",
  "fs",
]);

/** Every property name that is dangerous when reached through a computed key. */
const DANGEROUS_BRACKET_NAMES: ReadonlySet<string> = new Set([
  ...DETERMINISTIC_MEMBERS,
  ...NETWORK_MEMBERS,
  ...DYNAMIC_CODE_MEMBERS,
  ...STORAGE_MEMBERS,
  ...ESCAPE_MEMBERS,
]);

/** Bare identifiers that are always rejected regardless of receiver. */
const BARE_IDENTIFIERS: ReadonlyMap<
  string,
  { readonly rule: CodeComponentRule; readonly message: string }
> = new Map([
  ["fetch", { rule: "network-api", message: "fetch() is forbidden in a sandboxed code component" }],
  [
    "XMLHttpRequest",
    {
      rule: "network-api",
      message: "XMLHttpRequest is forbidden in a sandboxed code component",
    },
  ],
  [
    "WebSocket",
    { rule: "network-api", message: "WebSocket is forbidden in a sandboxed code component" },
  ],
  [
    "EventSource",
    { rule: "network-api", message: "EventSource is forbidden in a sandboxed code component" },
  ],
  [
    "importScripts",
    { rule: "dynamic-code", message: "importScripts() is forbidden in a sandboxed code component" },
  ],
  ["eval", { rule: "dynamic-code", message: "eval() is forbidden in a sandboxed code component" }],
  [
    "Function",
    {
      rule: "dynamic-code",
      message: "Function()/new Function() is forbidden in a sandboxed code component",
    },
  ],
  [
    "localStorage",
    { rule: "storage-api", message: "localStorage is forbidden in a sandboxed code component" },
  ],
  [
    "sessionStorage",
    { rule: "storage-api", message: "sessionStorage is forbidden in a sandboxed code component" },
  ],
  [
    "indexedDB",
    { rule: "storage-api", message: "indexedDB is forbidden in a sandboxed code component" },
  ],
  [
    "process",
    { rule: "sandbox-escape", message: "process is not available to a sandboxed code component" },
  ],
  [
    "require",
    {
      rule: "sandbox-escape",
      message: "require() is not available to a sandboxed code component",
    },
  ],
  [
    "child_process",
    { rule: "sandbox-escape", message: "child_process is not available to a code component" },
  ],
  ["fs", { rule: "sandbox-escape", message: "the fs module is not available to a code component" }],
  [
    "requestAnimationFrame",
    {
      rule: "non-deterministic-api",
      message:
        "requestAnimationFrame() is non-deterministic; drive the component from the frame context",
    },
  ],
  [
    "cancelAnimationFrame",
    {
      rule: "non-deterministic-api",
      message:
        "cancelAnimationFrame() is non-deterministic; drive the component from the frame context",
    },
  ],
  [
    "setTimeout",
    {
      rule: "non-deterministic-api",
      message: "setTimeout() is non-deterministic; drive the component from the frame context",
    },
  ],
  [
    "setInterval",
    {
      rule: "non-deterministic-api",
      message: "setInterval() is non-deterministic; drive the component from the frame context",
    },
  ],
]);

const NEW_EXPRESSION_RULES: ReadonlyMap<
  string,
  { readonly rule: CodeComponentRule; readonly message: string }
> = new Map([
  [
    "Date",
    {
      rule: "non-deterministic-api",
      message: "new Date() reads the wall clock; use the deterministic frame context instead",
    },
  ],
  [
    "Function",
    {
      rule: "dynamic-code",
      message: "new Function() compiles dynamic code and is forbidden in a code component",
    },
  ],
  [
    "WebSocket",
    { rule: "network-api", message: "new WebSocket() is forbidden in a sandboxed code component" },
  ],
  [
    "EventSource",
    {
      rule: "network-api",
      message: "new EventSource() is forbidden in a sandboxed code component",
    },
  ],
  [
    "XMLHttpRequest",
    {
      rule: "network-api",
      message: "new XMLHttpRequest() is forbidden in a sandboxed code component",
    },
  ],
]);

interface MemberRule {
  readonly rule: CodeComponentRule;
  readonly message: string;
}

/** Resolve a forbidden member access `base.member`, or `undefined` if allowed. */
function memberRuleFor(base: string, member: string): MemberRule | undefined {
  if (member === "random" && base === "Math") {
    return {
      rule: "non-deterministic-api",
      message: "Math.random() is non-deterministic; use the seeded ctx.rng instead",
    };
  }
  if (member === "now" && (base === "Date" || base === "performance")) {
    return {
      rule: "non-deterministic-api",
      message: `${base}.now() reads the wall clock; use the deterministic frame context`,
    };
  }
  if ((member === "getRandomValues" || member === "randomUUID") && base === "crypto") {
    return {
      rule: "non-deterministic-api",
      message: `crypto.${member}() is a platform entropy source; use the seeded ctx.rng instead`,
    };
  }
  if (member === "cookie" && base === "document") {
    return { rule: "storage-api", message: "document.cookie is forbidden in a code component" };
  }
  if (member === "sendBeacon" && base === "navigator") {
    return {
      rule: "network-api",
      message: "navigator.sendBeacon() is forbidden in a code component",
    };
  }
  if (GLOBAL_OBJECTS.has(base)) {
    if (DETERMINISTIC_MEMBERS.has(member)) {
      return {
        rule: "non-deterministic-api",
        message: `${base}.${member}() is non-deterministic; use the deterministic frame context`,
      };
    }
    if (NETWORK_MEMBERS.has(member)) {
      return {
        rule: "network-api",
        message: `${base}.${member} is forbidden in a sandboxed code component`,
      };
    }
    if (DYNAMIC_CODE_MEMBERS.has(member)) {
      return {
        rule: "dynamic-code",
        message: `${base}.${member} is forbidden dynamic code access`,
      };
    }
    if (STORAGE_MEMBERS.has(member)) {
      return {
        rule: "storage-api",
        message: `${base}.${member} is forbidden in a sandboxed code component`,
      };
    }
    if (ESCAPE_MEMBERS.has(member)) {
      return {
        rule: "sandbox-escape",
        message: `${base}.${member} is a sandbox escape and is forbidden`,
      };
    }
  }
  return undefined;
}

/* --------------------------------------------------------- structural pass */

function isPunct(token: Token | undefined, value: string): boolean {
  return token !== undefined && token.type === "punct" && token.value === value;
}

function isDot(token: Token | undefined): boolean {
  return isPunct(token, ".") || isPunct(token, "?.");
}

function isObjectLiteralKey(tokens: readonly Token[], position: number): boolean {
  const previous = tokens[position - 1];
  const next = tokens[position + 1];
  return isPunct(next, ":") && (isPunct(previous, "{") || isPunct(previous, ","));
}

/** Decode a statically-known computed key like `["eval"]` or `["ev" + "al"]`. */
function readStaticBracketKey(tokens: readonly Token[], openIndex: number): string | undefined {
  let position = openIndex + 1;
  let key = "";
  let sawString = false;
  while (position < tokens.length) {
    const token = tokens[position];
    if (token === undefined) return undefined;
    if (token.type === "string") {
      key += token.value;
      sawString = true;
      position += 1;
      continue;
    }
    if (isPunct(token, "+")) {
      if (!sawString) return undefined;
      position += 1;
      continue;
    }
    if (isPunct(token, "]")) {
      return sawString ? key : undefined;
    }
    return undefined;
  }
  return undefined;
}

/** Walk the object chain to the left of a `[` and return its names, root-first. */
function collectMemberChain(tokens: readonly Token[], openIndex: number): readonly string[] {
  const chain: string[] = [];
  let position = openIndex - 1;
  while (position >= 0) {
    const token = tokens[position];
    if (token === undefined) break;
    if (isDot(token)) {
      position -= 1;
      continue;
    }
    if (token.type === "ident") {
      chain.push(token.value);
      const before = tokens[position - 1];
      if (isDot(before)) {
        position -= 2;
        continue;
      }
      break;
    }
    if (token.type === "string") {
      const open = tokens[position - 1];
      if (isPunct(open, "[")) {
        chain.push(token.value);
        position -= 2;
        continue;
      }
      break;
    }
    if (isPunct(token, "]")) {
      let depth = 0;
      let cursor = position;
      while (cursor >= 0) {
        const current = tokens[cursor];
        if (isPunct(current, "]")) depth += 1;
        else if (isPunct(current, "[")) {
          depth -= 1;
          if (depth === 0) break;
        }
        cursor -= 1;
      }
      if (cursor < 0) break;
      position = cursor - 1;
      continue;
    }
    break;
  }
  return chain.reverse();
}

interface ViolationCollector {
  add(token: Token, rule: CodeComponentRule, message: string): void;
}

function createCollector(
  lines: readonly string[],
  violations: CodeComponentViolation[],
  seen: Set<string>,
): ViolationCollector {
  return {
    add(token, rule, message) {
      const key = `${String(token.line)}:${String(token.column)}:${rule}`;
      if (seen.has(key)) return;
      seen.add(key);
      const sourceLine = lines[token.line - 1] ?? "";
      const snippet = sourceLine.trim().slice(0, 240);
      violations.push({ line: token.line, column: token.column, rule, message, snippet });
    },
  };
}

function analyze(tokens: readonly Token[], collector: ViolationCollector): void {
  for (let position = 0; position < tokens.length; position += 1) {
    const token = tokens[position];
    if (token === undefined) continue;

    if (token.type === "punct" && token.value === "[") {
      const key = readStaticBracketKey(tokens, position);
      if (key === undefined || !DANGEROUS_BRACKET_NAMES.has(key)) continue;
      const chain = collectMemberChain(tokens, position);
      const reachesGlobal = chain.some((name) => GLOBAL_OBJECTS.has(name));
      const resolvesKnownRule = chain.some((name) => memberRuleFor(name, key) !== undefined);
      if (reachesGlobal || resolvesKnownRule || chain.length === 0) {
        collector.add(
          token,
          "obfuscated-access",
          `computed member access ${chain.length > 0 ? `${chain.join(".")}[...]` : "[...]"} resolves the forbidden name ${JSON.stringify(key)}; use a literal, permitted API instead`,
        );
      }
      continue;
    }

    if (token.type !== "ident") continue;

    const previous = tokens[position - 1];

    // `import(...)` — dynamic module evaluation.
    if (token.value === "import" && isPunct(tokens[position + 1], "(")) {
      collector.add(
        token,
        "dynamic-code",
        "dynamic import() is forbidden in a sandboxed code component",
      );
      continue;
    }

    // `new Date(...)`, `new Function(...)`, network constructors.
    if (token.value === "new") {
      // Only the direct `new X` form is checked here; member forms are covered
      // by the member-expression pass below.
      const target = tokens[position + 1];
      if (target !== undefined && target.type === "ident") {
        const rule = NEW_EXPRESSION_RULES.get(target.value);
        if (rule !== undefined) {
          collector.add(token, rule.rule, rule.message);
          continue;
        }
      }
      continue;
    }

    const property = isDot(previous);
    if (property) {
      const base = tokens[position - 2];
      if (base !== undefined && base.type === "ident") {
        const rule = memberRuleFor(base.value, token.value);
        if (rule !== undefined) {
          collector.add(base, rule.rule, rule.message);
        }
      }
      continue;
    }

    if (isObjectLiteralKey(tokens, position)) continue;

    const bare = BARE_IDENTIFIERS.get(token.value);
    if (bare !== undefined) {
      // `new Function()` / `new WebSocket()` are already reported at `new`.
      if (previous !== undefined && previous.type === "ident" && previous.value === "new") {
        continue;
      }
      collector.add(token, bare.rule, bare.message);
    }
  }
}

/**
 * Statically audit a code-component module.
 *
 * Returns a deterministic, source-ordered violation list. The check is purely
 * lexical/structural and never evaluates the source.
 */
export function auditCodeComponentSource(source: string): CodeComponentAuditResult {
  if (typeof source !== "string") {
    throw new TypeError("auditCodeComponentSource() requires a string source");
  }
  const lines = source.split(/\r?\n/);
  const { tokens } = tokenize(source);
  const violations: CodeComponentViolation[] = [];
  const seen = new Set<string>();
  analyze(tokens, createCollector(lines, violations, seen));
  violations.sort((left, right) => left.line - right.line || left.column - right.column);
  return {
    passed: violations.length === 0,
    violations: Object.freeze([...violations]),
    tokenCount: tokens.length,
    sourceLength: source.length,
  };
}
