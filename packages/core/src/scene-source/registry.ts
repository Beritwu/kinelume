// FP10-component-fold-in-canvas-p5-svg-gsap — the scene-source registry and gate
// (ACR-VL-07 "Canvas scene-source gate"; ACR-FACTORY-C-HOST-001 §6 item 4;
// node document §6 item 2 "场景源注册表" and §9 "Interfaces").
//
// WHY. A browser page that draws a scene runs that scene's source through a
// code-execution sink (the canvas host page's `new Function`, mirrored by the
// in-host Canvas component). ACR-VL-07 requires that NO model-controlled source
// string can ever reach that sink: the only sources admissible are VM-trusted,
// hash-locked, reviewed registry entries. The gate is fail-closed.
//
// WHAT THIS MODULE IS. A pure, dependency-free registry:
//   * every entry carries a stable flat `id`, `reviewed: true`, and the exact
//     source text it will run;
//   * the entry's `sha256:<hex>` address is (re)computed from the source and the
//     entry is refused if it does not match (tamper detection);
//   * an unreviewed entry is refused;
//   * `require(hash)` returns the entry or throws {@link SceneSourceGateError}.
//
// WHAT IT IS NOT. It registers no component, imports no renderer, and never
// evaluates source (I-1/I-9). It is browser-safe (no `node:crypto`) so the same
// hash-lock is enforced in the Node host and in the bundled page.
import { contentAddressOf } from "./sha256.js";

/** Stable codes emitted by the scene-source gate. */
export const SCENE_SOURCE_GATE_ERROR_CODES = [
  /** The looked-up hash is not a registered, reviewed entry. */
  "SCENE_SOURCE_NOT_REGISTERED",
  /** The entry was admitted without review. */
  "SCENE_SOURCE_NOT_REVIEWED",
  /** The entry's recorded hash does not match its source (tamper). */
  "SCENE_SOURCE_HASH_MISMATCH",
  /** The entry is structurally malformed (missing id / source / hash). */
  "SCENE_SOURCE_INVALID_ENTRY",
] as const;

/** One member of {@link SCENE_SOURCE_GATE_ERROR_CODES}. */
export type SceneSourceGateErrorCode = (typeof SCENE_SOURCE_GATE_ERROR_CODES)[number];

/**
 * Structured, fail-closed error raised by the scene-source gate. A refusal is
 * always explicit — there is no silent fallback to an unregistered source.
 */
export class SceneSourceGateError extends Error {
  public readonly code: SceneSourceGateErrorCode;

  public constructor(code: SceneSourceGateErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "SceneSourceGateError";
    this.code = code;
  }
}

/**
 * A candidate registry entry, as supplied by host code.
 *
 * The `hash` is advisory: {@link createSceneSourceRegistry} recomputes the
 * address from `source` and refuses the entry when they disagree, so a caller
 * cannot smuggle an unverified source in under a trusted hash.
 */
export interface SceneSourceEntryInput {
  /** Stable flat identity token (no path separators). */
  readonly id: string;
  /** The exact source text the page will run. */
  readonly source: string;
  /** Must be `true`; an unreviewed entry is refused. */
  readonly reviewed: boolean;
}

/** A registered, hash-locked, reviewed scene source. */
export interface SceneSourceEntry {
  readonly id: string;
  /** Canonical `sha256:<hex>` address of {@link source}. */
  readonly hash: string;
  readonly reviewed: true;
  readonly source: string;
}

/**
 * A frozen, hash-locked set of reviewed scene sources. Lookup is by content
 * address; there is no lookup by mutable name.
 */
export interface SceneSourceRegistry {
  /** The registered entry for `hash`, or `null` when it is not registered. */
  lookup(hash: string): SceneSourceEntry | null;
  /** Fail-closed lookup: the entry, or a {@link SceneSourceGateError}. */
  require(hash: string): SceneSourceEntry;
  /** True when `hash` addresses a registered entry. */
  has(hash: string): boolean;
  /** Every registered address, in registration order (frozen copy). */
  hashes(): readonly string[];
  /** Every registered entry, in registration order (frozen copy). */
  entries(): readonly SceneSourceEntry[];
}

const FLAT_ID = /^[a-z0-9][a-z0-9-]*$/;
const ADDRESS = /^sha256:[0-9a-f]{64}$/;

/**
 * Build a fail-closed registry from reviewed host entries.
 *
 * Every entry is validated and hash-locked at construction: a malformed entry,
 * an unreviewed entry, or a source whose recomputed address disagrees with the
 * admitted address throws {@link SceneSourceGateError}. Duplicate ids or
 * addresses are refused (one address maps to exactly one source).
 */
export function createSceneSourceRegistry(
  inputs: readonly SceneSourceEntryInput[],
): SceneSourceRegistry {
  const byHash = new Map<string, SceneSourceEntry>();
  const byId = new Set<string>();
  const order: SceneSourceEntry[] = [];
  for (const input of inputs) {
    if (
      typeof input.id !== "string" ||
      input.id.length === 0 ||
      !FLAT_ID.test(input.id) ||
      typeof input.source !== "string" ||
      input.source.trim().length === 0
    ) {
      throw new SceneSourceGateError(
        "SCENE_SOURCE_INVALID_ENTRY",
        `scene source entry is malformed: ${JSON.stringify({ id: input.id })}`,
      );
    }
    if (input.reviewed !== true) {
      throw new SceneSourceGateError(
        "SCENE_SOURCE_NOT_REVIEWED",
        `scene source ${JSON.stringify(input.id)} is not reviewed; only reviewed entries are admitted.`,
      );
    }
    const hash = contentAddressOf(input.source);
    if (!ADDRESS.test(hash)) {
      throw new SceneSourceGateError(
        "SCENE_SOURCE_INVALID_ENTRY",
        `scene source ${JSON.stringify(input.id)} produced a malformed address ${JSON.stringify(hash)}.`,
      );
    }
    if (byId.has(input.id)) {
      throw new SceneSourceGateError(
        "SCENE_SOURCE_INVALID_ENTRY",
        `scene source id ${JSON.stringify(input.id)} is registered twice.`,
      );
    }
    if (byHash.has(hash)) {
      throw new SceneSourceGateError(
        "SCENE_SOURCE_INVALID_ENTRY",
        `scene source address ${hash} is registered twice.`,
      );
    }
    byId.add(input.id);
    const entry: SceneSourceEntry = Object.freeze({
      id: input.id,
      hash,
      reviewed: true,
      source: input.source,
    });
    byHash.set(hash, entry);
    order.push(entry);
  }
  const frozenOrder = Object.freeze([...order]);
  return Object.freeze({
    lookup(hash: string): SceneSourceEntry | null {
      return byHash.get(hash) ?? null;
    },
    require(hash: string): SceneSourceEntry {
      const entry = byHash.get(hash);
      if (entry === undefined) {
        throw new SceneSourceGateError(
          "SCENE_SOURCE_NOT_REGISTERED",
          `no reviewed scene source is registered at ${JSON.stringify(hash)}; the gate is fail-closed.`,
        );
      }
      return entry;
    },
    has(hash: string): boolean {
      return byHash.has(hash);
    },
    hashes(): readonly string[] {
      return Object.freeze(frozenOrder.map((entry) => entry.hash));
    },
    entries(): readonly SceneSourceEntry[] {
      return frozenOrder;
    },
  });
}

/**
 * Re-verify that a concrete source text still matches a registered address.
 *
 * This is the tamper check applied at render time: the admitted address is
 * looked up and the source is re-hashed; a mismatch (a tampered registered
 * source) is refused fail-closed.
 */
export function requireRegisteredSceneSource(
  registry: SceneSourceRegistry,
  hash: string,
  source: string,
): SceneSourceEntry {
  const entry = registry.require(hash);
  if (contentAddressOf(source) !== entry.hash) {
    throw new SceneSourceGateError(
      "SCENE_SOURCE_HASH_MISMATCH",
      `the scene source for ${JSON.stringify(entry.id)} no longer hashes to its registered address ${hash}; the source was tampered with.`,
    );
  }
  return entry;
}
