// S6 (VM-REQ-RUNTIME-ASSET-SEPARATION-001 A15) — auto-candidate extraction
// contracts.
//
// The extraction worker reads ONLY the archived production run's frozen
// `resolved` + `result` CAS snapshots (plus the immutable binding document the
// run executed). It never reads the live mutable shot tables, so an edit that
// was reverted before the frozen snapshot can never leak into the candidate.

import type { ProjectStoreConnection } from "@motion/project-store";

import type { CapabilityInvocationEntity } from "../../commands/types.js";
import type {
  AnyLibraryPublicationEnvelope,
  LibraryDependencyRef,
  LibraryHostCompatibility,
  LibraryItemPin,
  LibraryParameterSlot,
  LibraryPayloadV2,
  LibraryProvenance,
  LibraryRequiresV2,
  LibraryScope,
  RecipeContent,
} from "../contract.js";
import type { LocalAssetLibrary } from "../store.js";
import type { ExtractionTaskStatus } from "@motion/project-store";

/**
 * The crash-safe resume point persisted in `checkpoint_json` BEFORE any package
 * is published. It carries the complete deterministic candidate payload, the
 * allocated immutable version and the output digest, so a retried worker uses
 * the EXACT same pin/version instead of minting a second one (RA-17).
 */
export interface ExtractionCheckpointV1 {
  readonly schemaVersion: 1;
  readonly logicalId: string;
  readonly version: string;
  /** `computeLibraryPayloadDigest(candidate)` (the output de-dupe identity). */
  readonly digest: string;
  readonly scope: LibraryScope;
  readonly candidate: LibraryPayloadV2;
  readonly evidenceRefs: readonly string[];
  readonly sourceRunId: string;
  readonly sourceAttemptId: string;
  readonly sourceLibraryBindingRef: string | null;
  readonly extractorBuild: string;
  readonly policyVersion: string;
  readonly createdAt: string;
}

/** Optional failure-window hooks used to prove crash-safe resumption. */
export interface ExtractionHooks {
  /** After the checkpoint is persisted, before the package is published. */
  readonly beforePublish?: (checkpoint: ExtractionCheckpointV1) => void;
  /** After the package is installed, before the task is acknowledged. */
  readonly beforeAcknowledge?: (
    checkpoint: ExtractionCheckpointV1,
    envelope: AnyLibraryPublicationEnvelope,
  ) => void;
}

/** Host seams for the extraction worker (no model-visible surface). */
export interface ProcessExtractionDeps {
  readonly connection: ProjectStoreConnection;
  /** The trusted host CAS root holding the run's immutable snapshots/evidence. */
  readonly casRoot: string;
  readonly assetLibrary: LocalAssetLibrary;
  /** Invoked after a candidate is installed so `find_recipe` sees it immediately. */
  readonly onLibraryItemInstalled?: (envelope: AnyLibraryPublicationEnvelope) => void;
  readonly hostCompatibility?: LibraryHostCompatibility;
  /** Optional evidence/dependency reader; defaults to the real host CAS. */
  readonly readCasObject?: (ref: string) => Uint8Array | null;
  /**
   * Optional explicit promotion target. The worker fails closed when it is
   * broader than what the frozen dependencies (and the source pin) allow
   * (RA-09): a project-private dependency can never be promoted to `global`.
   */
  readonly requestedScope?: LibraryScope;
  /** Overridable identity/clock for deterministic tests. */
  readonly extractorBuild?: string;
  readonly policyVersion?: string;
  readonly now?: () => number;
  readonly hooks?: ExtractionHooks;
}

export interface ExtractionTaskSummary {
  readonly taskId: string;
  readonly runId: string;
  readonly attemptId: string;
  readonly status: ExtractionTaskStatus;
  readonly published: boolean;
  readonly noChange: boolean;
  readonly pin?: LibraryItemPin;
  readonly digest?: string;
  readonly envelope?: AnyLibraryPublicationEnvelope;
  readonly evidenceRefs?: readonly string[];
  readonly sourceLibraryBindingRef?: string | null;
  readonly reason?: string;
}

/** The reusable, pure parts of the extraction (also used by manual promotion). */
export interface RecipeCompositionParts {
  readonly content: RecipeContent;
  readonly parameters: readonly LibraryParameterSlot[];
  readonly requires: LibraryRequiresV2;
}

export type NormalizedExtractionInvocation = CapabilityInvocationEntity;
export type ExtractionDependency = LibraryDependencyRef;
export type ExtractionProvenance = LibraryProvenance;
