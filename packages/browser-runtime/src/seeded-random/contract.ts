// N04-02 Seeded Random Contract — renderer-neutral interface for deterministic,
// reproducible pseudo-randomness.
//
// Source of truth:
//   - docs/construction/ARCHITECTURE.md §2.2 AI-06 「统一帧契约」：`frame=f(t)` + `seek` + `seed`.
//   - docs/research/motion-mcp-arch-review/09-browser-runtime-unification.md §2.3
//     表格「显式 seed」行：Remotion `random(seed)` / HyperFrames 禁止 unseeded random /
//     Canvas/p5 `randomSeed()/noiseSeed()`。该文件判定确定性只能统一为「契约」，不可统一为「实现」。
//   - docs/research/motion-mcp-arch-review/08-renderer-scope-classification.md §1.3：
//     A 级确定性由「纯函数 + seed + 固定后端 + headless 逐帧 capture」构造保证。
//
// 本契约只承诺 A 级确定性（同一工程、同一 seed、同一实现可稳定重渲），
// **不承诺 B 级确定性**（跨 GPU/OS/平台的逐字节浮点一致性），也不提供密码学安全性。

/**
 * A deterministic pseudo-random number generator bound to an explicit seed.
 *
 * Every value produced by an instance is a pure function of `seed` and the number
 * of prior draws, so two independent instances created from equal seeds produce
 * identical sequences.
 *
 * @remarks
 * **禁止未播种随机（No unseeded randomness）**：任何依赖本契约的适配器在渲染路径上
 * **禁止**调用全局 `Math.random()`（以及任何平台熵源 / `node:crypto` / 墙钟时间）。
 * 适配器必须经由 {@link SeededRandomFactory} 获取随机性，使同一 seed 可稳定重渲。
 *
 * `runSeededRandomConformanceSuite`（`./conformance`）提供运行时护栏：一个内部仍调用
 * 全局 `Math.random()` 的工厂会在「相同 seed 产生相同序列」检查上失败。
 */
export interface SeededRandom {
  /**
   * The explicit seed this instance was created from. Preserved verbatim so callers
   * (e.g. derived cache keys, provenance) can record the exact seed used.
   */
  readonly seed: string | number;

  /**
   * Return the next pseudo-random number in the half-open interval `[0, 1)`.
   *
   * The value is derived purely from `seed` and prior draws; repeated calls on the
   * same instance advance the internal state deterministically.
   */
  next(): number;

  /**
   * Return the next pseudo-random integer in the **closed** interval `[min, max]`
   * (both endpoints inclusive).
   *
   * @param min - Inclusive lower bound; must be an integer with `min <= max`.
   * @param max - Inclusive upper bound; must be an integer with `max >= min`.
   * @throws RangeError when `min` or `max` is not an integer, or when `max < min`.
   */
  nextInt(min: number, max: number): number;
}

/**
 * Factory signature for a {@link SeededRandom} implementation.
 *
 * Adapters depend on this signature rather than a concrete algorithm so the
 * reference implementation can be swapped without changing consumer code.
 */
export type SeededRandomFactory = (seed: string | number) => SeededRandom;
