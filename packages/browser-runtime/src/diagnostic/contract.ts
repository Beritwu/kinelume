// Diagnostic Envelope contract (N04-04-diagnostic-envelope).
//
// Frozen by:
//   - docs/research/motion-mcp-arch-review/09-browser-runtime-unification.md
//     §2.6 (error capture 判定「可统一（收益最高、成本最低）」；信封字段形状逐字取自此节)
//     and §4.1 (Diagnostic 信封 冻结行：统一字段形状，各 adapter 映射原生信号).
//   - docs/construction/ARCHITECTURE.md §2.4 AI-14 (Verifier 检查登记表 + 置信度
//     schema；诊断信封是 Verifier 消费的渲染期错误输入之一，两套 schema 保持可对接).
//
// 本契约只统一「字段形状」，不统一规则：按 `09` §2.6 风险①，Renderer 专属规则
// （HyperFrames lint 规则集、esbuild hints 等）留在各 adapter，不得折进本契约。

/**
 * The rendering phase a {@link DiagnosticEnvelope} originates from.
 *
 * The six members are the verbatim phase set frozen in
 * `docs/research/motion-mcp-arch-review/09-browser-runtime-unification.md` §2.6.
 */
export const DIAGNOSTIC_PHASES = [
  "compile",
  "asset",
  "load",
  "seek",
  "capture",
  "encode",
] as const;

/** Compile-time union derived from {@link DIAGNOSTIC_PHASES}. */
export type DiagnosticPhase = (typeof DIAGNOSTIC_PHASES)[number];

/**
 * Severity levels a {@link DiagnosticEnvelope} may carry.
 *
 * `info` is the genuine third level from `09` §2.6; it is deliberately narrow
 * (no `debug`/`fatal`) so the set stays a gate-relevant classification.
 */
export const DIAGNOSTIC_SEVERITIES = ["error", "warning", "info"] as const;

/** Compile-time union derived from {@link DIAGNOSTIC_SEVERITIES}. */
export type DiagnosticSeverity = (typeof DIAGNOSTIC_SEVERITIES)[number];

/**
 * Optional source location of a diagnostic.
 *
 * `line`/`col` are 1-based in practice and are stored as non-negative integers;
 * the contract does not require them, because several native signals (e.g.
 * runtime exceptions, asset load failures) carry no source coordinates.
 */
export interface DiagnosticSource {
  readonly file?: string;
  readonly line?: number;
  readonly col?: number;
}

/**
 * Unified renderer-time error/warning data structure.
 *
 * Adapter nodes (N04-05/06 Canvas, N05-02 Remotion) map their native signals
 * (headless Chrome `page.on('console')`/`page.on('pageerror')`, Remotion
 * `onBrowserLog`/`delayRender()` timeout, asset load failures, ...) into this
 * envelope so the Verifier (N06) consumes one field shape instead of N parallel
 * error formats. `09` §4.1 freezes exactly these fields; do not extend the core
 * field set in an adapter — use {@link DiagnosticEnvelope.rendererSpecific}.
 *
 * `rendererSpecific` is an escape hatch for human troubleshooting ONLY (esbuild
 * hints, lint rule ids, native error codes). Per `09` §2.6 风险① and this
 * node's §6.4, Verifier/Repair decision logic MUST NOT read its internal
 * structure: doing so would re-introduce Renderer coupling and defeat the
 * point of a single unified envelope.
 */
export interface DiagnosticEnvelope {
  /** Rendering phase this diagnostic originated from. */
  readonly phase: DiagnosticPhase;
  /** Gate-relevant severity. */
  readonly severity: DiagnosticSeverity;
  /** Stable machine-readable code, e.g. `FRAME_CAPTURE_FAILED`. */
  readonly code: string;
  /** Human-readable, adapter-produced message. */
  readonly message: string;
  /** Optional source location. */
  readonly source?: DiagnosticSource;
  /** Optional integer frame index, when the signal is frame-bound. */
  readonly frame?: number;
  /** Optional captured stack trace. */
  readonly stack?: string;
  /**
   * Renderer-specific escape hatch. Open `Record<string, unknown>` on purpose
   * (node §8): never narrow it to a single Renderer's shape. Troubleshooting
   * display only — not a decision input for Verifier/Repair.
   */
  readonly rendererSpecific?: Record<string, unknown>;
}
