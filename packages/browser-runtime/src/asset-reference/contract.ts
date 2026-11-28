// Asset Reference Contract (N04-03-asset-reference-contract).
//
// Frozen by:
//   - docs/construction/ARCHITECTURE.md §2.2 AI-05 (Core 对外契约语言中立;
//     大二进制走文件/CAS 引用) and §2.3 AI-11 (CAS-lite 寻址对象, `sha256:` 引用).
//   - docs/research/motion-mcp-arch-review/09-browser-runtime-unification.md
//     §2.2 (asset loader 只能部分统一) and §4.1 (Asset Reference Contract 冻结行:
//     Core 层统一资产引用 + CAS 暂存 + 内联/外链决策; 不接管加载时机).

/**
 * A content-addressed reference to an asset.
 *
 * `contentHash` is the canonical `sha256:<hex>` reference form from
 * `ARCHITECTURE.md` §2.3 `AI-11`. The remaining fields are advisory metadata
 * carried alongside the reference for adapter-side decisions and diagnostics.
 *
 * They are not a security guarantee: `ARCHITECTURE.md` §3 `I-10` requires
 * that a CAS hash never be treated as a security endorsement and that MIME be
 * validated at load time rather than trusted. This contract deliberately does
 * not carry raw bytes (`Buffer`/`ArrayBuffer`); `AI-05`/`AI-18` forbid large
 * binaries from crossing the Core<->adapter boundary.
 */
export interface AssetReference {
  /** Canonical content-addressed key, `sha256:<hex>`. */
  readonly contentHash: string;
  /** Declared media type, e.g. `image/png`. Validated on load, not trusted. */
  readonly mimeType: string;
  /** Declared size in bytes; a non-negative integer. */
  readonly sizeBytes: number;
  /** Optional original filename, for adapter-side hints and diagnostics. */
  readonly originalFilename?: string;
}

/**
 * The local form an {@link AssetReference} resolves to for a renderer adapter.
 *
 * Only the two forms required by the Canvas adapter are defined here. The
 * `kind` union is intentionally open at the type level via the discriminant:
 * an adapter that needs another local form (`staticFile()` handle, project-root
 * relative path, ...) is expected to widen this union in its own node rather
 * than have this contract pre-build Renderer-specific loaders. Streaming forms
 * (e.g. `'readable-stream'`) are deliberately NOT reserved here; see node doc
 * §9 `INTERFACE_QUESTION`.
 */
export type AssetResolution =
  | { readonly kind: "file-path"; readonly path: string }
  | { readonly kind: "data-url"; readonly url: string };

/**
 * Adapter-side resolver boundary: maps a content-addressed reference to a
 * local form the adapter's native loading mechanism can consume.
 *
 * Implementations (reading bytes from the CAS, writing temp files, building
 * data URLs, etc.) are explicitly OUT OF SCOPE for N04-03; this node fixes the
 * interface shape only. A production CAS-backed resolver belongs to the CAS
 * node (N02-04) and the adapter nodes (N04-05/N04-06), not here.
 *
 * A `resolve` call MUST make "not found" unambiguously distinguishable from
 * success (reject/throw or return a distinct error state); it must never
 * resolve to a value that a caller could mistake for a successful resolution.
 */
export interface AssetResolver {
  resolve(ref: AssetReference): Promise<AssetResolution>;
}
