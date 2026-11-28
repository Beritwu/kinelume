// S2 (VM-REQ-RUNTIME-ASSET-SEPARATION-001 A04) — stable invocation identity and
// versioned seed policy.
//
// The problem this module fixes:
//   * `capabilityId@version` (the resolution invocationId) cannot identify a
//     repeated component: a recipe may carry two `vcg.character.rig` instances.
//   * the legacy host seeded each layer from the invocation's own explicit seed
//     or the render seed. Reordering a recipe's instances did not change the
//     explicit seeds, but a policy that derives a seed from array position would.
//
// The rules here are pure and order-independent:
//   * `instance-id-v1` derives the effective seed from
//     `(projectSeed, shotId, instanceId)`; moving the invocation inside the
//     array therefore cannot change its animation.
//   * an invocation WITHOUT `instanceId` (an old revision, or a built-in package
//     that predates S2) keeps the legacy `seed` behaviour exactly and receives a
//     deterministic compatibility id derived from its immutable content, so a
//     restart yields the same id instead of a fresh random one.
//
// Nothing here is evaluated as code (I-1/I-9): every input is typed data.
import { canonicalizeCapabilityParams } from "@motion/project-store";

import type { CapabilityInvocationLike, InvocationSeedPolicy } from "./contract.js";

/** FNV-1a offset basis / prime, matching the host's stable string hash. */
const FNV_OFFSET_BASIS = 2166136261;
const FNV_PRIME = 16777619;

/** A stable, pure 32-bit FNV-1a hash of a string. */
export function stableStringHash32(text: string): number {
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return hash >>> 0;
}

/** A lowercase, fixed-width 8-hex-digit form of {@link stableStringHash32}. */
export function stableStringHashHex(text: string): string {
  return stableStringHash32(text).toString(16).padStart(8, "0");
}

export interface DeriveInstanceSeedInput {
  /** The owning project's seed. */
  readonly projectSeed: number;
  /** The owning shot id. */
  readonly shotId: string;
  /** The stable per-shot invocation-instance id. */
  readonly instanceId: string;
}

/**
 * Derive the effective seed for an `instance-id-v1` invocation.
 *
 * The result is a 32-bit non-negative integer (so {@link createSeededRng} can
 * accept it) and depends ONLY on `(projectSeed, shotId, instanceId)` — never on
 * the invocation's position in the array or on any other invocation.
 */
export function deriveInstanceSeed(input: DeriveInstanceSeedInput): number {
  const projectSeed = Number.isFinite(input.projectSeed) ? Math.trunc(input.projectSeed) : 0;
  return stableStringHash32(
    `vm-instance-seed-v1\u0000${projectSeed}\u0000${input.shotId}\u0000${input.instanceId}`,
  );
}

function safeIdSegment(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : fallback;
}

function timeKeyOf(invocation: CapabilityInvocationLike): string {
  const time = invocation.time;
  if (time === undefined) return "none";
  const easing = time.easing;
  return JSON.stringify([
    time.atFrame,
    time.durationInFrames ?? null,
    easing === undefined ? null : [easing.type, easing.params ?? []],
  ]);
}

/**
 * Derive a deterministic compatibility `instanceId` for a legacy invocation
 * that carries none.
 *
 * The id depends on the invocation's immutable content (capability id/version,
 * canonical params, target, time binding, explicit seed). Reordering distinct
 * invocations therefore keeps every id stable across restarts. `occurrence`
 * disambiguates truly identical invocations in the same shot (`-1`, `-2`, …);
 * identical invocations are interchangeable, so any assignment is deterministic.
 */
export function deriveCompatibilityInstanceId(
  invocation: CapabilityInvocationLike,
  occurrence = 0,
): string {
  const key = [
    invocation.capabilityId,
    invocation.version,
    invocation.target ?? "",
    canonicalizeCapabilityParams(invocation.params ?? {}),
    timeKeyOf(invocation),
    invocation.seed === undefined ? "none" : String(invocation.seed),
  ].join("\u0000");
  const base = `legacy-${safeIdSegment(invocation.capabilityId, "invocation")}-${stableStringHashHex(key)}`;
  const index = Number.isFinite(occurrence) ? Math.max(0, Math.trunc(occurrence)) : 0;
  return index === 0 ? base : `${base}-${index}`;
}

export interface InvocationIdentityContext {
  /** The owning project seed (required to derive an `instance-id-v1` seed). */
  readonly projectSeed?: number;
  /** The owning shot id (required to derive an `instance-id-v1` seed). */
  readonly shotId?: string;
  /** Zero-based occurrence of an identical legacy invocation in the same shot. */
  readonly occurrence?: number;
}

/** The resolved identity + effective seed of one invocation. */
export interface ResolvedInvocationIdentity {
  /** Stable per-shot instance identity; never absent. */
  readonly instanceId: string;
  /** The application group, when the invocation belongs to one. */
  readonly groupId?: string;
  /** The resolved policy; an omitted policy is the legacy policy. */
  readonly seedPolicy: InvocationSeedPolicy;
  /**
   * The effective seed. Explicit `seed` wins; otherwise `instance-id-v1` with a
   * complete context derives one. Absent means "preserve the host's legacy
   * fallback to the render seed".
   */
  readonly effectiveSeed?: number;
}

/**
 * Resolve the stable identity and effective seed of one invocation.
 *
 * Pure: it never mutates the invocation and never reads wall-clock/random state.
 */
export function resolveInvocationIdentity(
  invocation: CapabilityInvocationLike,
  context: InvocationIdentityContext = {},
): ResolvedInvocationIdentity {
  const seedPolicy: InvocationSeedPolicy =
    invocation.seedPolicy === "instance-id-v1" ? "instance-id-v1" : "legacy-index";
  const instanceId =
    typeof invocation.instanceId === "string" && invocation.instanceId.length > 0
      ? invocation.instanceId
      : deriveCompatibilityInstanceId(invocation, context.occurrence ?? 0);
  const explicitSeed =
    typeof invocation.seed === "number" && Number.isFinite(invocation.seed)
      ? Math.trunc(invocation.seed)
      : undefined;

  let effectiveSeed: number | undefined;
  if (explicitSeed !== undefined) {
    effectiveSeed = explicitSeed;
  } else if (
    seedPolicy === "instance-id-v1" &&
    typeof context.projectSeed === "number" &&
    Number.isFinite(context.projectSeed) &&
    typeof context.shotId === "string" &&
    context.shotId.length > 0
  ) {
    effectiveSeed = deriveInstanceSeed({
      projectSeed: context.projectSeed,
      shotId: context.shotId,
      instanceId,
    });
  }

  return Object.freeze({
    instanceId,
    seedPolicy,
    ...(typeof invocation.groupId === "string" && invocation.groupId.length > 0
      ? { groupId: invocation.groupId }
      : {}),
    ...(effectiveSeed !== undefined ? { effectiveSeed } : {}),
  });
}
