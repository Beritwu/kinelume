// N07-03-repair-execution-rollback — repair execution (graded gate + CAS publish).
//
// Sources of truth:
//   - docs/construction/ARCHITECTURE.md §2.4 AI-16: "默认 proposal，仅 Deterministic
//     层驱动窄自动快车道"; the six unconditional invariants (base revision /
//     predicted diff / rollback / bounded / max iterations / shot-local).
//   - docs/research/motion-mcp-arch-review/14-repair-safety.md §2.3 (rollback),
//     §2.6 (human-acceptance triggers), §3.2 (fast-lane iff five conditions).
//   - Node doc docs/construction/N07-repair/N07-03-repair-execution-rollback.md
//     §6/§7/§8/§9/§10/§11.
//   - ACR-001 (APPROVED WITH AMENDMENT) + N02-EXT-01: the CAS store primitives
//     `commitRevisionIfHead` and `setProjectHeadIfHead`.
//
// Scope (node §7/§8): this module only DECIDES and APPLIES one repair. It never
// loops (N07-04 owns `max_iterations`), never redefines `RepairProposal`
// (N07-02), and never writes `@motion/project-store` directly: every state
// write goes through the single-writer `@motion/project-store` Command API
// (`ProjectCommandApi`), and reads use the sanctioned read-only revision queries.
//
// `evaluateFastLaneEligibility` re-derives the five 14 §3.2 conditions on its own;
// N07-02's `eligible_for_fast_lane` annotation is a candidate hint only and is
// deliberately ignored here (node §6.2).

import type { ProjectStoreConnection } from "@motion/project-store";
import { getLatestRevision, getRevision } from "@motion/project-store";

import type { ProjectCommandApi, ShotEntity, UpdateShotPatch } from "../commands/types.js";
import { readShotEntity } from "../commands/read-model.js";
import { assertRepairProposal, type RepairProposal } from "./proposal-generation.js";
import type {
  BaseRevisionRef,
  BoundedWhitelist,
  PredictedDiffEntry,
  RollbackPoint,
} from "./invariants.js";

// ---------------------------------------------------------------------------
// Vocabulary.
// ---------------------------------------------------------------------------

/**
 * The three-state acceptance outcome, structurally isomorphic to MCP
 * `elicitation/create` (`accept`/`decline`/`cancel`; 14-repair-safety.md §2.6,
 * node §9 `INTERFACE_QUESTION`). N07-03 never issues the protocol call itself;
 * the caller passes an already-obtained result.
 */
export type AcceptanceResult = "accept" | "decline" | "cancel";

/**
 * The two store capabilities N07-03 needs. `connection` is used for read-only
 * revision queries (node §7 explicitly allows reading N02-03's revision
 * queries); `commands` is the single-writer Command API (AI-02) through which
 * every write flows.
 */
export interface RepairExecutionPorts {
  readonly connection: ProjectStoreConnection;
  readonly commands: ProjectCommandApi;
}

/** Options for {@link executeRepair} (node §9, extended with the store ports). */
export interface ExecuteRepairOptions {
  /** Required unless the proposal qualifies for the fast lane (node §6.4 Step 4). */
  readonly acceptance?: AcceptanceResult;
  readonly ports: RepairExecutionPorts;
}

/** Result of a successful {@link executeRepair} (node §9). */
export interface ExecuteRepairResult {
  readonly new_revision: BaseRevisionRef;
  readonly rollback_point: RollbackPoint;
  readonly executed_via_fast_lane: boolean;
}

/** Context for {@link requiresHumanAcceptance} beyond what a proposal carries. */
export interface RequiresHumanAcceptanceContext {
  /**
   * 14 §2.6(d): "交付前最终签署" is a caller/交付-flow decision that a
   * `RepairProposal` cannot encode, so it is supplied explicitly. Default false.
   */
  readonly finalDeliverySignoff?: boolean;
}

/** The frozen error identifiers raised by this module. */
export type RepairExecutionErrorCode =
  | "stale-revision"
  | "bounded-violation"
  | "acceptance-required"
  | "acceptance-declined"
  | "acceptance-cancelled"
  | "invalid-proposal"
  | "unsupported-param-path"
  | "invalid-rollback-point"
  | "rollback-target-missing";

/**
 * Raised by {@link executeRepair}/{@link rollback} when a repair cannot be
 * applied. `code` is the machine-readable discriminator; `"stale-revision"`
 * matches the N02-EXT-01 `StaleRevisionError` code so a caller can treat both
 * uniformly via {@link isStaleRevisionError}.
 */
export class RepairExecutionError extends Error {
  readonly code: RepairExecutionErrorCode;

  constructor(code: RepairExecutionErrorCode, message: string) {
    super(message);
    this.name = "RepairExecutionError";
    this.code = code;
  }
}

/**
 * True for either this module's `stale-revision` error or N02-EXT-01's
 * `StaleRevisionError` (both carry `code === "stale-revision"`).
 */
export function isStaleRevisionError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly code?: unknown }).code === "stale-revision"
  );
}

// ---------------------------------------------------------------------------
// Structural predicates (pure; used by the two public decision functions).
// ---------------------------------------------------------------------------

const CAS_HANDLE_PATTERN = /^sha256:[0-9a-f]{64}$/;
const ISO_8601_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** The 14 §3.2 grading layers; anything else is an unverified signal. */
const KNOWN_SIGNAL_LAYERS: readonly string[] = [
  "deterministic",
  "motion",
  "perceptual",
  "semantic",
];

/** Dotted `param_path` family = its first segment (mirrors N07-02). */
export function paramFamilyOf(paramPath: string): string {
  const [head] = paramPath.split(".");
  return head !== undefined && head.length > 0 ? head : paramPath;
}

/**
 * True iff every `predicted_diff` entry's `shot_id` and `param_path` family fall
 * inside `bounded` (14 §2.4 / R4). A missing/malformed whitelist is out of
 * bounds (fail-closed).
 */
export function isPredictedDiffWithinBounded(
  diff: readonly PredictedDiffEntry[],
  bounded: BoundedWhitelist | undefined,
): boolean {
  if (bounded === undefined || bounded === null) return false;
  const shotIds = new Set(Array.isArray(bounded.shot_ids) ? bounded.shot_ids : []);
  const families = new Set(Array.isArray(bounded.param_families) ? bounded.param_families : []);
  for (const entry of diff) {
    if (entry === null || typeof entry !== "object") return false;
    if (typeof entry.shot_id !== "string" || entry.shot_id.length === 0) return false;
    if (!shotIds.has(entry.shot_id)) return false;
    if (typeof entry.param_path !== "string" || entry.param_path.length === 0) return false;
    if (!families.has(paramFamilyOf(entry.param_path))) return false;
  }
  return true;
}

function canonicalValue(value: unknown): string {
  const encoded = JSON.stringify(value);
  return encoded === undefined ? "undefined" : encoded;
}

/**
 * The idempotency check of the fast lane (14 §3.2: "幂等（重复执行结果一致）").
 *
 * Applying a parameter-level diff is idempotent iff it is a well-defined
 * function: no two entries for the same `(shot_id, param_path)` may disagree on
 * `new_value`. A conflicting pair makes the repeated result order-dependent, so
 * the repair is not idempotent. The check is a deterministic, side-effect-free
 * function of the proposal (node §6.2 permits "确定性函数 + 无副作用校验或等价手段").
 */
export function isIdempotentPredictedDiff(diff: readonly PredictedDiffEntry[]): boolean {
  const byTarget = new Map<string, string>();
  for (const entry of diff) {
    const key = `${entry.shot_id}\u0000${entry.param_path}`;
    const value = canonicalValue(entry.new_value);
    const existing = byTarget.get(key);
    if (existing !== undefined && existing !== value) return false;
    byTarget.set(key, value);
  }
  return true;
}

/**
 * True iff `rollback_point` is structurally a valid pointer to the base
 * project's revision: a well-formed `(project_id, sha256 revision_id)` handle
 * with a valid ISO-8601 `created_at`. Existence in the store is re-verified by
 * {@link executeRepair} (which holds a connection).
 */
export function isValidRollbackPoint(
  rollbackPoint: RollbackPoint | undefined,
  baseRevision: BaseRevisionRef | undefined,
): boolean {
  if (rollbackPoint === undefined || rollbackPoint === null || typeof rollbackPoint !== "object") {
    return false;
  }
  const handle = rollbackPoint.revision_handle;
  if (handle === undefined || handle === null || typeof handle !== "object") return false;
  if (typeof handle.project_id !== "string" || handle.project_id.length === 0) return false;
  if (typeof handle.revision_id !== "string" || !CAS_HANDLE_PATTERN.test(handle.revision_id)) {
    return false;
  }
  if (
    typeof rollbackPoint.created_at !== "string" ||
    !ISO_8601_PATTERN.test(rollbackPoint.created_at)
  ) {
    return false;
  }
  if (baseRevision !== undefined && handle.project_id !== baseRevision.project_id) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Public decision functions (node §9).
// ---------------------------------------------------------------------------

/**
 * The narrow automatic fast lane (node §6.2, 14 §3.2). Returns `true` iff ALL of:
 *   1. `shot_scope === "single-shot"`;
 *   2. every `predicted_diff` entry is inside `bounded`;
 *   3. `rollback_point` is filled and structurally valid;
 *   4. `predicted_diff` is non-empty;
 *   5. the diff is idempotent (well-defined function of its targets);
 * and the source layer is `"deterministic"`.
 *
 * N07-02's `eligible_for_fast_lane` is intentionally NOT consulted: this is the
 * authoritative, independently re-derived gate.
 */
export function evaluateFastLaneEligibility(proposal: RepairProposal): boolean {
  if (proposal === null || typeof proposal !== "object") return false;
  const diff = Array.isArray(proposal.predicted_diff) ? proposal.predicted_diff : [];
  const source = proposal.source_verifier_result;
  return (
    proposal.shot_scope === "single-shot" &&
    diff.length > 0 &&
    isPredictedDiffWithinBounded(diff, proposal.bounded) &&
    isValidRollbackPoint(proposal.rollback_point, proposal.base_revision) &&
    isIdempotentPredictedDiff(diff) &&
    source !== undefined &&
    source !== null &&
    source.layer_tag === "deterministic"
  );
}

/**
 * The four 14 §2.6 human-acceptance triggers (node §6.3). Any one makes an
 * explicit human decision mandatory:
 *   (a) the diff crosses the bounded whitelist;
 *   (b) it is driven by Semantic QA or an unrecognised (unverified) signal;
 *   (c) it is not rollbackable, or writes/overwrites files
 *       (`bounded.writable_files` non-empty);
 *   (d) the caller marks it a pre-delivery final sign-off.
 */
export function requiresHumanAcceptance(
  proposal: RepairProposal,
  context: RequiresHumanAcceptanceContext = {},
): boolean {
  if (proposal === null || typeof proposal !== "object") return true;
  const diff = Array.isArray(proposal.predicted_diff) ? proposal.predicted_diff : [];
  const layer = proposal.source_verifier_result?.layer_tag;

  const crossesBounded = !isPredictedDiffWithinBounded(diff, proposal.bounded);
  const semanticOrUnverified =
    layer === "semantic" || typeof layer !== "string" || !KNOWN_SIGNAL_LAYERS.includes(layer);
  const writesFiles =
    proposal.bounded !== undefined &&
    proposal.bounded !== null &&
    Array.isArray(proposal.bounded.writable_files) &&
    proposal.bounded.writable_files.length > 0;
  const unrollbackable =
    !isValidRollbackPoint(proposal.rollback_point, proposal.base_revision) || writesFiles;
  const finalSignoff = context.finalDeliverySignoff === true;

  return crossesBounded || semanticOrUnverified || unrollbackable || finalSignoff;
}

// ---------------------------------------------------------------------------
// Untrusted-content escaping for the confirmation gate (I-6, node §6.6).
// ---------------------------------------------------------------------------

/**
 * Neutralises untrusted Verifier evidence / diff text before it is shown in the
 * confirmation gate (ARCHITECTURE.md §3 I-6: the Repair loop feeds error
 * information back, so it must be treated as untrusted). Strips control
 * characters and defuses code fences and tags so the text cannot be mistaken for
 * instructions or markup. This node never issues the protocol call itself; the
 * caller (N08) uses this helper when it does.
 */
export function escapeUntrustedContent(text: string): string {
  // Strip ASCII control characters (keeping tab/newline) without a
  // control-character regex (`no-control-regex`), then defuse fences and tags.
  let stripped = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const isControl =
      code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127;
    if (!isControl) stripped += char;
  }
  return stripped
    .replace(/```/g, "'''")
    .replace(/<\/?[a-zA-Z][^>]*>/g, (tag) => tag.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
}

/** Builds an escaped, human-readable summary of a proposal for the acceptance gate. */
export function buildAcceptancePrompt(proposal: RepairProposal): string {
  const source = proposal.source_verifier_result;
  const header = [
    `Repair proposal for check ${escapeUntrustedContent(String(source?.check_id ?? ""))}`,
    `layer=${escapeUntrustedContent(String(source?.layer_tag ?? ""))} ` +
      `confidence=${escapeUntrustedContent(String(source?.confidence ?? ""))}`,
    `evidence=${escapeUntrustedContent(String(source?.evidence_ref ?? ""))}`,
  ];
  const changes = (Array.isArray(proposal.predicted_diff) ? proposal.predicted_diff : []).map(
    (entry) =>
      `- ${escapeUntrustedContent(String(entry.shot_id))} ` +
      `${escapeUntrustedContent(String(entry.param_path))}: ` +
      `${escapeUntrustedContent(canonicalValue(entry.old_value))} -> ` +
      `${escapeUntrustedContent(canonicalValue(entry.new_value))}`,
  );
  return [...header, "changes:", ...changes].join("\n");
}

// ---------------------------------------------------------------------------
// Diff application (single-writer Command API only).
// ---------------------------------------------------------------------------

const PATCHABLE_TOP_LEVEL = new Set([
  "order",
  "time",
  "renderer",
  "capability",
  "escapeHatch",
  "acceptance",
  "provenance",
]);

function cloneJson<T>(value: T): T {
  return structuredClone(value);
}

/** Immutably sets `value` at a dotted `path` inside a cloned structure. */
function setAtPath(root: unknown, path: readonly string[], value: unknown): unknown {
  if (path.length === 0) return value;
  const [key, ...rest] = path;
  if (key === undefined) return value;

  if (Array.isArray(root)) {
    const index = Number(key);
    const copy = root.map((item) => cloneJson(item));
    copy[index] = setAtPath(root[index], rest, value);
    return copy;
  }
  if (root !== null && typeof root === "object") {
    const record = root as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    for (const [existingKey, existingValue] of Object.entries(record)) {
      copy[existingKey] = cloneJson(existingValue);
    }
    copy[key] = setAtPath(record[key], rest, value);
    return copy;
  }
  return { [key]: setAtPath(undefined, rest, value) };
}

/**
 * Turns one `predicted_diff` entry into an `updateShot` patch by merging the new
 * value into the current Shot document at `param_path`. Only the Shot's patchable
 * top-level fields are accepted; anything else is refused (node §8: no unbounded
 * write path).
 */
export function buildShotPatch(current: ShotEntity, entry: PredictedDiffEntry): UpdateShotPatch {
  const [head, ...rest] = entry.param_path.split(".");
  if (head === undefined || head.length === 0) {
    throw new RepairExecutionError(
      "unsupported-param-path",
      `predicted_diff param_path ${JSON.stringify(entry.param_path)} is empty.`,
    );
  }
  if (head === "order") {
    if (rest.length > 0) {
      throw new RepairExecutionError(
        "unsupported-param-path",
        `predicted_diff param_path ${JSON.stringify(entry.param_path)} cannot descend into "order".`,
      );
    }
    return { order: entry.new_value as number };
  }
  if (!PATCHABLE_TOP_LEVEL.has(head)) {
    throw new RepairExecutionError(
      "unsupported-param-path",
      `predicted_diff param_path ${JSON.stringify(entry.param_path)} targets an unpatchable Shot field.`,
    );
  }
  const currentValue = (current as unknown as Record<string, unknown>)[head];
  const merged = setAtPath(currentValue, rest, entry.new_value);
  return { [head]: merged } as UpdateShotPatch;
}

/**
 * Freezes the rollback point (node §6.4 Step 2). Reuses N07-02's rollback point
 * when it is structurally valid and its target revision still exists in the
 * store; otherwise re-solidifies it from the (already CAS-verified) base
 * revision. The rollback target is always a revision of the same project.
 */
export function resolveRollbackPoint(
  proposal: RepairProposal,
  connection: ProjectStoreConnection,
): RollbackPoint {
  const candidate = proposal.rollback_point;
  if (isValidRollbackPoint(candidate, proposal.base_revision)) {
    const target = getRevision(connection, candidate.revision_handle.revision_id);
    if (target !== null && target.projectId === proposal.base_revision.project_id) {
      return candidate;
    }
  }
  return {
    revision_handle: {
      project_id: proposal.base_revision.project_id,
      revision_id: proposal.base_revision.revision_id,
    },
    created_at: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Public entry point (node §9).
// ---------------------------------------------------------------------------

/**
 * Execute exactly one repair (node §6.4). Order of operations:
 *   1. validate the proposal against N07-01's six invariants (fail closed);
 *   2. refuse an out-of-bounds diff unconditionally (node §8/§11 AC5);
 *   3. base-revision CAS pre-check — no write occurs before it passes (R1);
 *   4. freeze the rollback point (R3);
 *   5. fast-lane eligibility OR an explicit `acceptance === "accept"`;
 *   6. apply the diff through the Command API and publish a new revision via
 *      `commitRevisionIfHead` (atomic CAS; a concurrent head advance yields
 *      `stale-revision` and leaves the project pointer on the old revision).
 *
 * The caller (N07-04) MUST have already enforced `max_iterations`; this function
 * handles a single execution only.
 */
export async function executeRepair(
  proposal: RepairProposal,
  options: ExecuteRepairOptions,
): Promise<ExecuteRepairResult> {
  const validated = assertRepairProposal(proposal);
  const { connection, commands } = options.ports;
  const projectId = validated.base_revision.project_id;
  const baseRevisionId = validated.base_revision.revision_id;
  const diff = validated.predicted_diff;

  // Node §8: no unbounded automatic repair. This is a hard refusal, regardless
  // of the `eligible_for_fast_lane` annotation and of any acceptance.
  if (!isPredictedDiffWithinBounded(diff, validated.bounded)) {
    throw new RepairExecutionError(
      "bounded-violation",
      `Repair predicted_diff leaves the bounded whitelist for project ${JSON.stringify(projectId)}; refusing (R4).`,
    );
  }

  // Step 1 — base-revision compare-and-swap pre-check (R1). Read-only; no write
  // happens before this passes, so a stale base never mutates anything.
  const head = getLatestRevision(connection, projectId);
  const actualHeadRevisionId = head === null ? null : head.revisionId;
  if (actualHeadRevisionId !== baseRevisionId) {
    throw new RepairExecutionError(
      "stale-revision",
      `Repair base revision ${JSON.stringify(baseRevisionId)} for project ` +
        `${JSON.stringify(projectId)} is stale: the current head is ` +
        `${actualHeadRevisionId === null ? "absent" : JSON.stringify(actualHeadRevisionId)} (R1).`,
    );
  }

  // Step 2 — freeze the rollback point (R3).
  const rollbackPoint = resolveRollbackPoint(validated, connection);

  // Step 3/4 — the narrow fast lane or an explicit confirmation.
  const fastLane = evaluateFastLaneEligibility(validated);
  const acceptance = options.acceptance;
  if (acceptance === "decline") {
    throw new RepairExecutionError(
      "acceptance-declined",
      `Repair for project ${JSON.stringify(projectId)} was explicitly declined; nothing was executed.`,
    );
  }
  if (acceptance === "cancel") {
    throw new RepairExecutionError(
      "acceptance-cancelled",
      `Repair for project ${JSON.stringify(projectId)} was cancelled; nothing was executed.`,
    );
  }
  if (!fastLane && acceptance !== "accept") {
    throw new RepairExecutionError(
      "acceptance-required",
      `Repair for project ${JSON.stringify(projectId)} is not fast-lane eligible and has no ` +
        `"accept" confirmation; refusing to execute (AI-16 graded default).`,
    );
  }

  // Step 5 — apply the diff through the single-writer Command API, then publish
  // the new revision with an atomic CAS commit.
  for (const entry of diff) {
    const current = readShotEntity(connection, entry.shot_id);
    if (current === null) {
      throw new RepairExecutionError(
        "invalid-proposal",
        `Repair targets shot ${JSON.stringify(entry.shot_id)}, which does not exist in project ` +
          `${JSON.stringify(projectId)}.`,
      );
    }
    const patch = buildShotPatch(current, entry);
    await commands.updateShot({ shotId: entry.shot_id, patch });
  }

  const committed = await commands.commitRevisionIfHead({
    projectId,
    expectedHeadRevisionId: baseRevisionId,
  });

  // Step 6 — the new revision handle and the rollback point.
  return {
    new_revision: { project_id: projectId, revision_id: committed.revisionId },
    rollback_point: rollbackPoint,
    executed_via_fast_lane: fastLane,
  };
}
