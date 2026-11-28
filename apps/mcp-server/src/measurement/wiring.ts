// FP12-measurement-producers — app-level wiring.
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP12-001.md §6
// items 1-2 and node doc FP12-measurement-producers.md §6/§9 ("apps/mcp-server
// 接线").
//
// This module is COMPOSITION ONLY: it binds the measurement producer (over the
// real kinocut transport) and the per-Shot-revision intent-manifest store into
// one `evaluateShotArtifact` call, and it exposes the operator intent flow that
// writes a validated manifest for an exact revision. It adds no tool to the
// frozen surface and holds no Project truth of its own.
import { createStdioKinocutTransport, type KinocutTransport } from "@motion/export-ffmpeg";
import {
  evaluateArtifact,
  type MeasurementEvaluation,
  type ProduceArtifactFactsOptions,
} from "@motion/measurement-producers";
import {
  getShotIntentManifest,
  putShotIntentManifest,
  type ProjectStoreConnection,
  type ShotIntentManifestRecord,
} from "@motion/project-store";
import {
  validateIntentManifest,
  type DeliveryExpectedSpec,
  type FrameRate,
  type HostLayoutBoxMetadata,
  type IntentManifest,
} from "@motion/verifier";

/** Raised when a stored intent manifest is not a valid manifest. */
export class IntentManifestStoreError extends Error {
  readonly issues: readonly string[];
  constructor(message: string, issues: readonly string[]) {
    super(message);
    this.name = "IntentManifestStoreError";
    this.issues = issues;
  }
}

/** Request to measure and verify one artifact for one Shot revision. */
export interface EvaluateShotArtifactInput {
  readonly projectId: string;
  readonly shotId: string;
  /** The exact Shot revision being evaluated; its manifest is read verbatim. */
  readonly revisionId: string;
  readonly artifactPath: string;
  readonly expectedSpec: DeliveryExpectedSpec;
  readonly frameRate: FrameRate;
  readonly readingTimeBoxes?: readonly HostLayoutMetadata[];
  readonly workDirectory: string;
  readonly maxFrames?: number;
}

type HostLayoutMetadata = HostLayoutBoxMetadata;

/** Options for {@link createArtifactMeasurement}. */
export interface ArtifactMeasurementOptions {
  readonly connection: ProjectStoreConnection;
  /** Allowed path roots for the artifact and the decode work directory (I-3). */
  readonly allowedRoots: readonly string[];
  /** Transport override; defaults to the local kinocut stdio CLI. */
  readonly transport?: KinocutTransport;
  /** Transient directory for kinocut files. */
  readonly tempDir?: string;
}

/** The wired measurement + intent-manifest seam. */
export interface ArtifactMeasurement {
  /**
   * Read the intent manifest stored for the exact revision (or `null`), then
   * measure the artifact and run the verifier decision layer. A manifest stored
   * for a DIFFERENT revision is never read.
   */
  evaluateShotArtifact(input: EvaluateShotArtifactInput): Promise<MeasurementEvaluation>;
  /**
   * The operator intent flow: validate and persist a manifest for an exact
   * revision (reviewer + reason required). Fails closed on an invalid manifest.
   */
  writeIntentManifest(input: {
    readonly projectId: string;
    readonly shotId: string;
    readonly revisionId: string;
    readonly manifest: IntentManifest;
    readonly reviewer: string;
    readonly reason: string;
  }): ShotIntentManifestRecord;
  /** Read the stored manifest for one exact revision (validated), or `null`. */
  readIntentManifest(
    projectId: string,
    shotId: string,
    revisionId: string,
  ): IntentManifest | null;
}

function validateStoredManifest(record: ShotIntentManifestRecord): IntentManifest {
  const validation = validateIntentManifest(record.manifest);
  if (!validation.valid || validation.manifest === null) {
    throw new IntentManifestStoreError(
      `stored intent manifest for shot ${record.shotId} revision ${record.revisionId} is invalid`,
      validation.errors.map((error) => `${error.path}: ${error.message}`),
    );
  }
  return validation.manifest;
}

/** Compose the producer and the intent-manifest store into one seam. */
export function createArtifactMeasurement(
  options: ArtifactMeasurementOptions,
): ArtifactMeasurement {
  const { connection } = options;

  const readIntentManifest = (
    projectId: string,
    shotId: string,
    revisionId: string,
  ): IntentManifest | null => {
    const record = getShotIntentManifest(connection, { projectId, shotId, revisionId });
    return record === null ? null : validateStoredManifest(record);
  };

  return {
    readIntentManifest,

    writeIntentManifest(input) {
      const validation = validateIntentManifest(input.manifest);
      if (!validation.valid || validation.manifest === null) {
        throw new IntentManifestStoreError(
          "refusing to store an invalid intent manifest",
          validation.errors.map((error) => `${error.path}: ${error.message}`),
        );
      }
      return putShotIntentManifest(connection, {
        projectId: input.projectId,
        shotId: input.shotId,
        revisionId: input.revisionId,
        manifest: validation.manifest as unknown as Record<string, unknown>,
        reviewer: input.reviewer,
        reason: input.reason,
      });
    },

    async evaluateShotArtifact(input) {
      const manifest = readIntentManifest(input.projectId, input.shotId, input.revisionId);
      const transport =
        options.transport ??
        createStdioKinocutTransport(options.tempDir !== undefined ? { tempDir: options.tempDir } : {});
      const produceOptions: ProduceArtifactFactsOptions = { transport };
      return evaluateArtifact(
        {
          artifactPath: input.artifactPath,
          allowedRoots: options.allowedRoots,
          frameRate: input.frameRate,
          expectedSpec: input.expectedSpec,
          workDirectory: input.workDirectory,
          manifest,
          ...(input.readingTimeBoxes !== undefined
            ? { readingTimeBoxes: input.readingTimeBoxes }
            : {}),
          ...(input.maxFrames !== undefined ? { maxFrames: input.maxFrames } : {}),
        },
        produceOptions,
      );
    },
  };
}
