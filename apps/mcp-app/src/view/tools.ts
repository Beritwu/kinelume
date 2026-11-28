// N08-04-mcp-app-ui-view — the View-side tool-name guards.
//
// Authority: docs/construction/ARCHITECTURE.md §2.1 `AI-04` / §6 (S1–S4) and
// docs/construction/N08-mcp-app-gateway/N08-01-tool-surface-schema-freeze.md:
// the View may only originate calls to the frozen, renderer-neutral, family-level
// V1 tool surface, and no free-payload entry point (`motion.execute`, names with a
// `.`) may ever be invoked. `N08-01-FIX-01` narrowed that surface to the 9 real
// capabilities.
//
// The authoritative tool list lives in `apps/mcp-server` (`TOOL_NAMES`). This
// module deliberately does NOT re-declare it: the View is constructed with an
// explicit `toolVocabulary` supplied by the composition root (the Host/server
// wiring), and these guards enforce the renderer-neutral / no-free-payload
// properties on every name the View dispatches. That keeps a single source of
// truth for the frozen surface while still failing closed in the View.

/** Renderer names that must never appear in a UI-originated tool name (`AI-04`/S2). */
export const RENDERER_NAMES = [
  "remotion",
  "canvas",
  "skia",
  "ffmpeg",
  "hyperframes",
  "svg",
  "three",
  "blender",
  "manim",
] as const;

/** Case-insensitive alternation over {@link RENDERER_NAMES}. */
export const RENDERER_NAME_PATTERN = new RegExp(`(${RENDERER_NAMES.join("|")})`, "i");

/** Un-typed free-payload tool names are rejected (`.` namespacing; `15` §3.3). */
export const FREE_PAYLOAD_TOOL_NAME_PATTERN = /\./;

/** Raised when a tool invocation would violate the frozen surface rules. */
export class ToolVocabularyError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ToolVocabularyError";
    this.code = code;
  }
}

/**
 * Assert a tool name is renderer-neutral and not a free-payload entry point. This
 * is applied to every `tools/call` the View originates, independent of the
 * injected vocabulary.
 */
export function assertToolNameSafe(name: unknown): asserts name is string {
  if (typeof name !== "string" || name.length === 0) {
    throw new ToolVocabularyError("invalid-tool-name", "tool name must be a non-empty string");
  }
  if (RENDERER_NAME_PATTERN.test(name)) {
    throw new ToolVocabularyError(
      "renderer-name-in-tool",
      `tool name must not contain a Renderer name (AI-04/S2): ${name}`,
    );
  }
  if (FREE_PAYLOAD_TOOL_NAME_PATTERN.test(name)) {
    throw new ToolVocabularyError(
      "free-payload-tool",
      `tool name must not be a free-payload entry point: ${name}`,
    );
  }
}

/**
 * Build the closed tool vocabulary the View is allowed to call. The names come
 * from the composition root, which passes the frozen N08-01 `TOOL_NAMES`.
 */
export function createToolVocabulary(names: readonly string[]): ReadonlySet<string> {
  const vocabulary = new Set<string>();
  for (const name of names) {
    assertToolNameSafe(name);
    vocabulary.add(name);
  }
  return vocabulary;
}

/** Assert `name` is in the View's closed vocabulary, else fail closed. */
export function assertToolAllowed(name: string, vocabulary: ReadonlySet<string>): void {
  assertToolNameSafe(name);
  if (!vocabulary.has(name)) {
    throw new ToolVocabularyError(
      "tool-not-in-vocabulary",
      `tool ${JSON.stringify(name)} is not part of the frozen V1 vocabulary supplied to the View`,
    );
  }
}
