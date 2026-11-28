// Recipe Retrieval Index Contract (N03-05-recipe-retrieval-index).
//
// Frozen by:
//   - docs/construction/ARCHITECTURE.md §6 (MCP 工具面冻结, S3): "L3 只走检索：
//     Shot Recipe 永不枚举为工具，只经 `find_recipe` + `compose_recipe`".
//     A Recipe is therefore RETRIEVAL DATA, never a registered executable entry
//     and never a `create_*` tool.
//   - docs/research/motion-mcp-arch-review/05-capability-runtime-evaluation.md
//     §1.6 风险 F (发现走检索而非枚举), §1.4 风险 D (接口与内容分离版本;
//     内容寻址 + 不可变引用; 运行时 Pin 到 revision, 禁止浮到 latest), §4.2
//     机制表「发现」/「版本」rows (检索优先 + 内容寻址).
//   - docs/construction/ARCHITECTURE.md §2.3 AI-11 (CAS-lite 寻址对象) for the
//     `sha256:` content reference and §2.2 AI-08 for the data-not-code rule.
//
// Field alignment (HARD, node doc §9): `RecipeIndexEntry.contentRef` reuses the
// frozen N02-04 CAS-lite `sha256:<64 lowercase hex>` handle VERBATIM (imported
// from `@motion/project-store`); this module must never invent a second
// addressing format (node doc §8). `RecipeIndexEntry.revision` is an
// independent content version, deliberately separate from the Capability
// interface version (05 §1.4 应对 1).
//
// A Recipe entry carries NO executable payload and NO recipe content body: it is
// metadata plus a content-address handle. There is no eval / exec / new Function
// / dynamic import channel anywhere in this submodule (ARCHITECTURE.md §3 I-1,
// §4 I-9).

/**
 * One indexed Recipe metadata record.
 *
 * This is discovery data only. It never carries the recipe content body (that
 * is CAS-addressed by {@link contentRef} and out of this node's scope) and it
 * is never enumerable as a model-visible tool (ARCHITECTURE.md §6 S3).
 */
export interface RecipeIndexEntry {
  /** Recipe identifier, e.g. `product-hero-reveal`. */
  readonly id: string;
  /** Human-readable display name. */
  readonly name: string;
  /** One-line summary used by free-text discovery. */
  readonly summary: string;
  /** Discovery category, e.g. `product-reveal`. */
  readonly category: string;
  /** Discovery tags; a query `tags` filter is a subset match over these. */
  readonly tags: readonly string[];
  /** Optional discovery energy classification, e.g. `low` | `high`. */
  readonly energy?: string;
  /**
   * Content address of the (out-of-scope) recipe content body, in the frozen
   * N02-04 CAS-lite `sha256:<64 lowercase hex>` form.
   */
  readonly contentRef: string;
  /**
   * Independent content revision, PINNED explicitly. There is deliberately no
   * implicit `latest` resolution path anywhere in this submodule
   * (05 §1.4 应对 3; node doc §8).
   */
  readonly revision: string;
  /**
   * Optional N03-03 Pattern id this Recipe's thin-wrap would instantiate from,
   * IF the Recipe provides a thin-wrap at all. When present it must resolve to a
   * registered Pattern at registration time (node doc §4 HARD precondition:
   * Recipe 的实例化基础是对已注册 Pattern 的组合引用). The Recipe still carries
   * no content and no executable composition here.
   */
  readonly patternId?: string;
}

/**
 * Structured Recipe discovery query.
 *
 * Matching is deterministic metadata filtering only — never semantic retrieval
 * and never a model call (node doc §12). There is no arbitrary expression
 * evaluation channel (`ARCHITECTURE.md` §4 I-9).
 */
export interface RecipeQuery {
  /** Exact category match when provided. */
  readonly category?: string;
  /** Subset match: the entry must carry every listed tag. */
  readonly tags?: readonly string[];
  /** Exact energy match when provided. */
  readonly energy?: string;
  /** Deterministic, case-insensitive substring match over name + summary. */
  readonly freeText?: string;
}

/** One registration problem, addressed to a precise location. */
export interface RecipeRegistrationIssue {
  /** Location, e.g. `entries[1].contentRef`. */
  readonly path: string;
  /** Human-readable, fail-closed diagnostic. */
  readonly message: string;
}

/**
 * Result of a Recipe index registration attempt.
 *
 * Fail-closed: if any issue is found, `valid` is `false`, `registered` is empty,
 * and the in-memory index is left unchanged — registration never partially
 * applies (mirrors the N03-01 manifest and N03-02/N03-03 registries).
 */
export interface RecipeRegistrationResult {
  /** `true` iff every entry was accepted and written. */
  readonly valid: boolean;
  /** Entries written to the index; empty whenever `valid` is `false`. */
  readonly registered: readonly RecipeIndexEntry[];
  /** Every registration issue found; empty iff `valid` is `true`. */
  readonly issues: readonly RecipeRegistrationIssue[];
}
