// FP01-session-identity-tool-surface-procedure — pre-dispatch session binding
// admission at the gateway request boundary.
//
// Authority:
//   - docs/construction/architecture-changes/ACR-FACTORY-FP01-001.md §6.1
//     (APPROVED 2026-10-08): before any dispatch the gateway MUST verify that
//     the project exists and has a head, and that an explicit
//     `_meta.headRevisionId` equals the stored head. One error mapping, no
//     second code for the same condition:
//       missing or blank identity            -> `unauthenticated`
//       reserved anonymous/default/shared    -> `anonymous-identity`
//       project does not exist               -> `project-not-found` (gateway-local)
//       claimed head differs from stored head-> `stale-revision`
//     `stale-revision` applies uniformly to ordinary-session reads and writes
//     (including `find_recipe`); a historical read is a separate future
//     contract and a stale session is never reinterpreted as one.
//   - docs/construction/ARCHITECTURE.md §3 I-8 (explicit identity, no shared
//     anonymous bucket) and §3 I-5 (no credential-less call).
//
// The stored head is Project truth owned by Core; the gateway reads it through
// the `AgentFacade` seam (AI-02) and holds none of it. This check is
// fail-closed: a rejected call has performed no dispatch and changes no state.
import type { SessionContext } from "@motion/core/agent-facade";

import { GatewayToolError } from "../gateway/errors.js";
import { assertExplicitIdentity } from "./identity-enforcement.js";

/**
 * The read-only Core truth this check needs. `AgentFacade` satisfies it
 * structurally; tests may supply a deterministic double.
 */
export interface SessionHeadReader {
  /** Stored canonical head of `ctx.projectId`, or `null` when none exists. */
  readSessionHead(ctx: SessionContext): string | null;
}

/**
 * Admit one ordinary-session tool call, or throw the single mapped error.
 *
 * Order matters: the project identity field is checked before stored truth is
 * read, and stored truth (project exists with a head) is checked before the
 * head field is judged, so an unknown project reports `project-not-found`
 * instead of being folded into `unauthenticated`. A blank or reserved head on
 * an existing project still reports `unauthenticated`/`anonymous-identity`.
 */
export interface SessionAdmissionOptions {
  /**
   * S4 (A06/A07): a `update_shot` call that carries a host-supplied
   * `applicationToken` must reach Core so the DURABLE application record can be
   * consulted BEFORE the ordinary stale-head gate: a retried logical apply
   * returns its original result even after the head moved. Identity, project
   * existence and head presence are still enforced; only the head-equality
   * comparison is deferred to Core, which checks it for a genuinely new
   * application.
   */
  readonly allowStaleHead?: boolean;
}

export function assertSessionBinding(
  reader: SessionHeadReader,
  ctx: SessionContext,
  options: SessionAdmissionOptions = {},
): void {
  assertExplicitIdentity("projectId", ctx.projectId);

  const storedHeadRevisionId = reader.readSessionHead(ctx);
  if (storedHeadRevisionId === null) {
    throw new GatewayToolError(
      "project-not-found",
      `no project with id ${JSON.stringify(ctx.projectId)} exists (or it has no head); ` +
        "refusing the call before any dispatch",
    );
  }

  assertExplicitIdentity("headRevisionId", ctx.headRevisionId);
  if (options.allowStaleHead === true) {
    return;
  }
  if (ctx.headRevisionId !== storedHeadRevisionId) {
    // Same code as Core's `StaleRevisionError` (`stale-revision`); the gateway
    // introduces no second head-mismatch code. The class itself is
    // command-parameterized (compare-and-swap), which this command-agnostic
    // admission check cannot honestly supply, so the code is shared.
    throw new GatewayToolError(
      "stale-revision",
      `claimed headRevisionId ${JSON.stringify(ctx.headRevisionId)} does not equal the stored head ` +
        `${JSON.stringify(storedHeadRevisionId)} of project ${JSON.stringify(ctx.projectId)}; ` +
        "refusing a stale session (no state change)",
    );
  }
}
