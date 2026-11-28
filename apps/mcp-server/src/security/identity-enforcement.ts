// N09-07-identity-enforcement-sessions — I-8 identity enforcement at the gateway
// request boundary.
//
// Authority:
//   - docs/construction/ARCHITECTURE.md §3 I-8 (身份强制：多租户/多会话必须显式
//     校验调用方身份，禁止静默退化为共享匿名桶；每会话状态与 CAS 读边界按身份
//     隔离) — 合规级不变量.
//   - docs/research/motion-mcp-arch-review/18-security-architecture.md §5 I-8,
//     §1.1 TS-5 (the `sessionId ?? "anonymous"` anti-pattern) and §2.2 R-7.
//   - docs/construction/N09-security-hardening/N09-07-identity-enforcement-sessions.md
//     §6.1/§6.2/§10.1/§11.
//
// Audit result (see docs/construction/proof/N09-07.md): the V1 identity model has
// no anonymous fallback. N08-03's S layer rejects reserved session keys
// (`RESERVED_SESSION_KEYS`, R-S3) and N09-03's gateway rejects a credential-less
// call (`assertAuthenticatedGatewayCall`, I-5). This module closes the one
// remaining request-boundary gap: an identity field that is *present but is a
// reserved sentinel* (`anonymous`/`default`/`shared`) must be rejected fail-closed
// too, so both identity boundaries (the S-layer session key and the gateway
// project identity) share ONE reserved-identity definition and neither can
// silently degrade to a shared bucket.
//
// It is a pure, dependency-free guard: it reads no Project state, performs no I/O,
// and introduces no new authentication protocol (node §8).
import { GatewayToolError } from "../gateway/errors.js";
import { RESERVED_SESSION_KEYS } from "../gateway/session/projection.js";

/**
 * Identity sentinels that denote a shared/anonymous bucket. They are exactly the
 * S-layer's reserved session keys, reused so both identity boundaries agree on one
 * definition (R-S3 / I-8).
 */
export const RESERVED_IDENTITY_KEYS: readonly string[] = RESERVED_SESSION_KEYS;

/** The identity-bearing fields of a gateway call (ACR-002 `SessionContext`). */
export type IdentityField = "projectId" | "headRevisionId";

/** Normalize an identity value the same way at every boundary (trim only). */
export function normalizeIdentity(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** True when `value` is a reserved shared/anonymous identity sentinel. */
export function isReservedIdentity(value: unknown): boolean {
  const normalized = normalizeIdentity(value).toLowerCase();
  return (RESERVED_IDENTITY_KEYS as readonly string[]).includes(normalized);
}

/**
 * Assert one identity field is explicit: non-empty and not a reserved
 * shared/anonymous sentinel. Throws `unauthenticated` for a missing/blank field
 * and `anonymous-identity` for a sentinel, so neither can reach the facade. The
 * normalized (trimmed) value is returned for callers that need it.
 */
export function assertExplicitIdentity(field: IdentityField, value: unknown): string {
  const normalized = normalizeIdentity(value);
  if (normalized.length === 0) {
    throw new GatewayToolError(
      "unauthenticated",
      `gateway call requires a non-empty ${field} (I-8)`,
    );
  }
  if (isReservedIdentity(normalized)) {
    throw new GatewayToolError(
      "anonymous-identity",
      `${field} ${JSON.stringify(value)} is a shared anonymous/default identity; ` +
        "refusing to merge the caller into a shared bucket (I-8)",
    );
  }
  return normalized;
}

/**
 * Assert a gateway call carries an explicit, non-shared identity in both fields
 * (I-8). This supplements N09-03's `assertAuthenticatedGatewayCall` (I-5) with the
 * reserved-sentinel rejection that AC1's "missing *or invalid* identity" clause
 * names: a blank field is `unauthenticated`, a reserved sentinel is
 * `anonymous-identity`, and neither reaches a facade call.
 */
export function assertExplicitGatewayIdentity(ctx: {
  readonly projectId?: string;
  readonly headRevisionId?: string;
}): void {
  assertExplicitIdentity("projectId", ctx.projectId);
  assertExplicitIdentity("headRevisionId", ctx.headRevisionId);
}
