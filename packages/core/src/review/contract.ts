// FP17-independent-review-channel — Core review-channel contracts.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-FP17-001.md
// (APPROVED 2026-10-15) §6. The review channel is a Core-internal operation
// (never a model-visible tool — the 9-tool surface stays frozen): it runs a
// review in an INDEPENDENT context from the authoring context, routes a
// VisualFinding into the Verifier registry as an evidence-only ADVISORY entry,
// and then to a bounded RepairProposal (N07) whose execution keeps the six AI-16
// invariants and the CAS head guard.
//
// Every model call goes through the FP47 gateway and receives only FP15 derived
// images (node §6 item 3); findings and reports are persisted as evidence and
// are never treated as project truth (node §6 item 4, AI-15/AI-16).
import type { EvidenceBinding, EvidenceStore, ProjectStoreConnection } from "@motion/project-store";
import type {
  CheckConfidence,
  CheckRegistry,
  CheckRegistryEntry,
  ReviewBaselineRevision,
  ReviewBundle,
  VisualFinding,
} from "@motion/verifier";

import type { ProjectCommandApi } from "../commands/types.js";
import type {
  AcceptanceResult,
  MaxIterationsPolicy,
  RepairLoopResult,
  RepairProposal,
  VerifierCheckResult,
} from "../repair/index.js";

// ---------------------------------------------------------------------------
// Independent review context (node §6 item 1)
// ---------------------------------------------------------------------------

/** A reference to the authoring (creation) context a review must NOT share. */
export interface AuthoringContextRef {
  readonly contextId: string;
}

/**
 * The review context. `kind` is the literal `"review"`, and
 * `sharesTranscriptWithAuthoring` MUST be false: a review that shares the
 * authoring session/history is not independent and is rejected.
 */
export interface ReviewContext {
  readonly contextId: string;
  readonly kind: "review";
  readonly sharesTranscriptWithAuthoring: boolean;
}

// ---------------------------------------------------------------------------
// Review model port (FP47 gateway + FP15 derived images)
// ---------------------------------------------------------------------------

/** A derived review image handed to the model (never a raw/hot frame, FP15). */
export interface ReviewImagePayload {
  readonly evidenceRef: string;
  readonly sha256: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
  /** The FP14 evidence binding (revision / frame / executed document / shot). */
  readonly binding: EvidenceBinding;
}

/** A request to materialize derived review images from FP14 evidence handles. */
export interface ReviewImageMaterializeRequest {
  readonly projectId: string;
  readonly refs: readonly string[];
}

/**
 * The image-materialization seam. In production this is the FP15 transport
 * (count/size/MIME/dimension/quality caps, derived-only); in tests it is a
 * deterministic fixture. It fails closed on a non-derived (raw/hot) or
 * over-limit input.
 */
export interface ReviewImageMaterializer {
  materialize(request: ReviewImageMaterializeRequest): Promise<readonly ReviewImagePayload[]>;
}

/** The untrusted model output (I-6): data, never instructions. */
export interface ReviewModelRawOutput {
  readonly checkSource: "vlm" | "human" | "program";
  readonly confidence: CheckConfidence;
  readonly summary: string;
  readonly paramPath?: string;
  readonly correctedValue?: unknown;
  readonly paramFamily?: string;
}

/** One request to the review model, through the FP47 gateway. */
export interface ReviewModelRequest {
  readonly projectId: string;
  readonly bundleRef: string;
  readonly baselineRevision: ReviewBaselineRevision;
  readonly ruleVersion: string;
  /** The fixed review instruction (never carries a tool surface). */
  readonly prompt: string;
  readonly images: readonly ReviewImagePayload[];
  /** FP31 identity of the (paid) logical operation. */
  readonly logicalPaidOperationId: string;
  readonly sessionId: string;
}

/**
 * The review-model seam. In production it is backed by the FP47 gateway
 * (`callExternalModel`) with the opencode-go `deepseek-v4-flash` provider
 * (estimate 0, FP31 not bypassed); in tests it is a deterministic fixture.
 */
export interface ReviewModelPort {
  review(request: ReviewModelRequest): Promise<ReviewModelRawOutput>;
}

// ---------------------------------------------------------------------------
// Channel result
// ---------------------------------------------------------------------------

/** The result of `submitVisualFinding` (node §9). */
export interface SubmitVisualFindingResult {
  /** The registry advisory entry id the finding was routed to. */
  readonly registryEntryId: string;
  /** True when the finding grounded on an already-registered advisory entry. */
  readonly routedToExisting: boolean;
  /** The `sha256:` handle of the persisted finding report (evidence). */
  readonly reportRef: string;
  /** The generated RepairProposal, when the finding located a repair target. */
  readonly proposal?: RepairProposal;
  /** A stable id for the proposal (its content hash), when one was generated. */
  readonly proposalId?: string;
  /** The bounded repair loop report, when execution was requested. */
  readonly repairLoop?: RepairLoopResult;
  /** The new revision handle produced by a successful bounded repair. */
  readonly newRevision?: { readonly project_id: string; readonly revision_id: string };
}

/** Options for `submitVisualFinding` (execution is opt-in). */
export interface SubmitVisualFindingOptions {
  /** Execute the bounded repair after generating the proposal. Default false. */
  readonly execute?: boolean;
  /** The human acceptance forwarded to every repair execution (AI-16). */
  readonly acceptance?: AcceptanceResult;
  /** The repair iteration policy; defaults to the frozen N07-01 default. */
  readonly iterationPolicy?: MaxIterationsPolicy;
  /** The Verifier re-check the bounded loop calls after each execution. */
  readonly reverify?: (
    context: { readonly proposal: RepairProposal; readonly iteration: number },
  ) => Promise<VerifierCheckResult | null> | VerifierCheckResult | null;
}

/** Configuration of the review channel. */
export interface ReviewChannelConfig {
  readonly connection: ProjectStoreConnection;
  /** Defaults to `createProjectCommandApi(connection)`. */
  readonly commandApi?: ProjectCommandApi;
  readonly evidenceStore: EvidenceStore;
  /** The trusted CAS root (bundle/report manifests are content-addressed here). */
  readonly casRoot: string;
  readonly registry: CheckRegistry;
  readonly model: ReviewModelPort;
  /** Derived-image materializer (FP15 transport in production). */
  readonly materializer: ReviewImageMaterializer;
  /** Overridable clock for deterministic report timestamps. */
  readonly now?: () => string;
}

/** The review channel's pure routing decisions exposed for tests/proofs. */
export interface ReviewChannel {
  /** Persist a review bundle manifest; returns it with its content-addressed `bundleRef`. */
  putBundle(input: Omit<ReviewBundle, "bundleRef">): ReviewBundle;
  /** Read a persisted review bundle by its `bundleRef`, or `null`. */
  getBundle(bundleRef: string): ReviewBundle | null;
  /** Read a persisted finding/report by its `sha256:` handle, or `null`. */
  getReport(reportRef: string): string | null;
  /** Run a review in an independent context; produces a VisualFinding (evidence). */
  runIndependentReview(
    review: ReviewContext,
    authoring: AuthoringContextRef,
    bundleRef: string,
  ): Promise<{ readonly finding: VisualFinding; readonly reportRef: string }>;
  /** Route a VisualFinding to an advisory entry (then a bounded RepairProposal). */
  submitVisualFinding(
    bundleRef: string,
    finding: VisualFinding,
    options?: SubmitVisualFindingOptions,
  ): Promise<SubmitVisualFindingResult>;
}

/** The frozen review instruction (node §6 item 3); carries no tool surface. */
export const REVIEW_PROMPT =
  "You are an independent visual reviewer. Inspect the attached derived review " +
  "images and report, as EVIDENCE only, whether the rendered shot matches its " +
  "intent. Reply with a JSON object " +
  '{"checkSource":"vlm","confidence":"clean|check|suspect","summary":"...",' +
  '"paramPath":"<optional dotted shot parameter>","correctedValue":<optional>}. ' +
  "Your report is advisory and is never treated as an approved/blocked verdict.";

export type { CheckRegistryEntry, VisualFinding };
