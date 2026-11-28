// FP29-derivatives-license-binding — the derivation contracts
// (ACR-FACTORY-FP29-001 §6 item 1, §9; owner-approved interim
// ACR-FACTORY-FP29-002 option B, 2026-10-17).
//
// `deriveAsset` converts an ALREADY operator-admitted CAS asset into a
// derivative through the existing kinocut transport, records the AI-12
// provenance edge and copies the parent's license declaration by copy (never by
// inference). This module defines the boundary shapes only; it calls nothing.
//
// THE RUNNER SEAM (I-13 / I-14). Every recipe that decodes externally sourced
// bytes must run through a single seam, {@link DerivationRunner}. Today the
// production implementation of that seam is the existing kinocut transport
// (`createKinocutDerivationRunner` in `@motion/export-ffmpeg`) under the I-4
// byte/wall-clock/process-tree quotas ONLY — the owner-approved interim of
// ACR-FACTORY-FP29-002 option B, which deliberately does NOT run inside the FP30
// AppContainer. FP30-FIX-01 (option A) replaces this seam's implementation with
// `createIsolationHost(...).runIsolated(...)` plus a host-configured,
// never-caller-supplied decoder `runtimeRoots` grant, so the decode lands inside
// the FP30 gate. Keeping derivation behind this one seam is what makes that swap
// a one-implementation change and no caller change.
import type { MediaInterval } from "@motion/project-store";

/**
 * Derivation inputs are CAS content handles ONLY. A URL, a filesystem path or
 * any model-supplied string is not a `sha256:<64 lowercase hex>` handle and is
 * refused at the entry (ACR-FACTORY-FP29-002 approval condition 3).
 */
export type DerivationAssetRef = string;

/** The two kinocut operations the FP29 recipe set is built from. */
export const DERIVATION_OPERATIONS = ["convert", "extract-audio"] as const;
export type DerivationOperation = (typeof DERIVATION_OPERATIONS)[number];

/**
 * A typed, caller-independent derivation invocation handed to a
 * {@link DerivationRunner}.
 *
 * It carries a typed operation/format/quality only — never an FFmpeg argument or
 * filtergraph string. The runner (the kinocut transport today, `runIsolated`
 * after FP30-FIX-01) owns the process and the decoder argv construction (I-13).
 */
export interface DerivationInvocation {
  readonly operation: DerivationOperation;
  /** Absolute path of the materialized source (a verified copy inside the workspace). */
  readonly inputPath: string;
  /** Absolute path the derivative is written to (inside the workspace). */
  readonly outputPath: string;
  /** Target container/audio format, e.g. `mp4` / `webm` / `wav`. */
  readonly format: string;
  /** Optional quality hint, e.g. `high` (convert only). */
  readonly quality?: string;
  readonly timeoutMs: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
}

/** Raw observation of one derivation run (the runner's result). */
export interface DerivationRunResult {
  /** The command actually run (single token, never a shell line). */
  readonly command: string;
  /** Structured argv actually passed to the decoder client. */
  readonly argv: readonly string[];
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutBytes: number;
  readonly stderrBytes: number;
  readonly wallClockMs: number;
  /** The decoder client version actually observed, or `null` when unprobeable. */
  readonly kinocutVersion: string | null;
}

/**
 * The single seam through which derivation reaches a decoder process.
 *
 * A runner MUST return raw observation only and MUST NOT build FFmpeg commands
 * or filtergraphs. See the module header for the FP30-FIX-01 replacement plan.
 */
export interface DerivationRunner {
  describe(): { readonly kind: string; readonly command: string };
  run(invocation: DerivationInvocation): Promise<DerivationRunResult>;
}

/** A frozen derivation recipe: a typed conversion with a fixed output identity. */
export interface DerivationRecipe {
  /** The stable recipe id, e.g. `video.format.mp4`. */
  readonly id: string;
  readonly operation: DerivationOperation;
  /** Target format passed to kinocut. */
  readonly format: string;
  /** Optional quality hint passed to kinocut. */
  readonly quality?: string;
  /** The Asset kind the derivative is ingested as. */
  readonly outputKind: "video" | "audio";
  /** The header-detected media type the derivative MUST hash to. */
  readonly outputMediaType: "video/mp4" | "video/webm" | "audio/wav";
  /** The output file extension (flat name inside the workspace). */
  readonly extension: string;
  /**
   * `true` when the recipe is byte-deterministic (identical output across runs).
   * `false` records a nondeterminism flag on the derivative (the spike found
   * `video.format.webm` nondeterministic; RESULTS.md §2).
   */
  readonly deterministic: boolean;
}

/** A request of {@link import("./derive.js").deriveAsset}. */
export interface DeriveAssetRequest {
  readonly projectId: string;
  /** A `sha256:` handle of an asset ALREADY admitted to `projectId`. Never a URL/path. */
  readonly assetRef: DerivationAssetRef;
  /** A known {@link DerivationRecipe.id}. */
  readonly recipeId: string;
  /** Optional recipe parameters (recorded on the AI-12 provenance record). */
  readonly params?: Readonly<Record<string, unknown>>;
  /** An existing, real directory the materialized source and the output are written to. */
  readonly workspace: string;
  /** The revision the AI-12 provenance edge is anchored at; defaults to the project head. */
  readonly revisionId?: string;
  /** Overridable for deterministic tests; defaults to now (ISO-8601). */
  readonly createdAt?: string;
}

/** Options of {@link import("./derive.js").deriveAsset}. */
export interface DeriveAssetOptions {
  /** The runner seam (see the module header). Required; a missing runner fails closed. */
  readonly runner?: DerivationRunner;
  /** Host-supplied allowed workspace roots; the workspace must sit under one when given. */
  readonly allowedWorkspaceRoots?: readonly string[];
  /** Per-run decoder wall-clock ceiling (I-4). */
  readonly timeoutMs?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  /** I-4 byte ceiling for the derivative ingest. */
  readonly maxBytes?: number;
  /** I-4 wall-clock ceiling for the derivative ingest. */
  readonly maxWallClockMs?: number;
  /** Injectable clock (epoch ms). */
  readonly now?: () => number;
}

/**
 * The AI-12 provenance record of one derivative (node §6 / §10).
 *
 * `derivedFrom` is the parent asset's content hash (the `asset -> asset` edge
 * names it); the remaining fields are the tool version and the recipe/parameter
 * edge that the frozen edge model cannot carry on its own, so they are persisted
 * on the derivative's Asset `meta.derivation`.
 */
export interface DerivationRecord {
  /** The parent asset's `sha256:` content handle (the edge source). */
  readonly derivedFrom: string;
  /** The derivative's `sha256:` content handle (the edge target). */
  readonly derivedRef: string;
  readonly recipeId: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** The decoder client version actually observed. */
  readonly kinocutVersion: string | null;
  /** The structured decoder argv actually run. */
  readonly argv: readonly string[];
  readonly deterministic: boolean;
  /** True when a nondeterministic recipe's nondeterminism flag was recorded. */
  readonly nondeterministic: boolean;
  /**
   * The hash of the materialized source copy ACTUALLY handed to the decoder
   * (the extra receipt field, ACR-FACTORY-FP29-001 §6 item 3). For an admitted
   * asset the verified copy re-hashes to the parent's content address.
   */
  readonly materializedSourceHash: string;
  /** The hash of the produced derivative bytes. */
  readonly outputHash: string;
  readonly ranAt: string;
}

/** The result of a successful {@link import("./derive.js").deriveAsset}. */
export interface DerivedAsset {
  readonly parentRef: string;
  readonly derivedRef: string;
  readonly projectId: string;
  readonly recipeId: string;
  readonly kind: "video" | "audio";
  readonly mediaType: string;
  readonly sizeBytes: number;
  /** The declared license COPIED from the parent (never inferred); `null` when the parent has none. */
  readonly license: string | null;
  /** The declared attribution copied from the parent; `null` when none. */
  readonly attribution: string | null;
  readonly createdAt: string;
  /** True when this call wrote a new derivative; false on an idempotent re-derive. */
  readonly created: boolean;
  readonly record: DerivationRecord;
}

/** A frame-domain reference window re-exported for binding callers. */
export type DerivationInterval = MediaInterval;
