// FP17-independent-review-channel — the Core review channel.
//
// The single Core-internal seam that closes the review half of the loop
// (`render -> observe -> review -> repair`). It is NOT a model-visible tool and
// adds nothing to the frozen 9-tool surface (node §6, ACR §6 item 4).
//
// Flow:
//   * `putBundle`        — persist a Review Bundle manifest (evidence refs,
//                          baseline revision, rule version), content-addressed.
//   * `runIndependentReview` — run a review in an INDEPENDENT context: resolve
//                          FP14 derived images, call the model through the
//                          injected FP47-backed port, and produce a VisualFinding
//                          (persisted as evidence, never truth).
//   * `submitVisualFinding`  — validate + route the finding into the Verifier
//                          registry as an evidence-only ADVISORY entry, then
//                          generate (and optionally execute) a bounded
//                          RepairProposal against the CAS head guard (AI-16).
//
// Governance: a finding registered from a vlm/human (evidence-only) source is
// never fail-closed; the base revision is checked with the same CAS head guard
// as a repair (a stale finding is refused); only FP14 `reference_eligible`
// (derived) images are admitted to a review.
import {
  computeContentHash,
  createCasByteStore,
  getLatestRevision,
  type EvidenceStore,
  type ProjectStoreConnection,
  type RevisionRecord,
  type CasByteStore,
} from "@motion/project-store";
import {
  isEvidenceOnlyMeasurement,
  validateReviewBundle,
  validateVisualFinding,
  type CheckRegistry,
  type CheckRegistryEntry,
  type ReviewBundle,
  type VisualFinding,
} from "@motion/verifier";

import { createProjectCommandApi } from "../commands/index.js";
import { readShotEntity } from "../commands/read-model.js";
import type { ProjectCommandApi, ShotEntity } from "../commands/types.js";
import {
  DEFAULT_REPAIR_ITERATION_POLICY,
  RepairExecutionError,
  assertValidIterationPolicy,
  generateRepairProposal,
  runBoundedRepairLoop,
  type RepairLoopResult,
  type RepairProposal,
  type VerifierCheckResult,
} from "../repair/index.js";
import type {
  AuthoringContextRef,
  ReviewChannel,
  ReviewChannelConfig,
  ReviewContext,
  SubmitVisualFindingResult,
} from "./contract.js";
import { assertIndependentReviewContext } from "./context.js";
import { REVIEW_PROMPT } from "./contract.js";
import { ReviewChannelError } from "./errors.js";

/** Read a dotted `param_path` value out of a Shot entity (or `undefined`). */
function readValueAtPath(entity: unknown, paramPath: string): unknown {
  let current: unknown = entity;
  for (const segment of paramPath.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** Whether a resolved evidence binding names a shot. */
function shotIdOf(binding: { readonly shotId?: string }): string | undefined {
  return binding.shotId;
}

/**
 * Create the review channel over a project store, the FP14 evidence store, a
 * check registry and the injected model/materializer seams.
 */
export function createReviewChannel(config: ReviewChannelConfig): ReviewChannel {
  const connection: ProjectStoreConnection = config.connection;
  const commandApi: ProjectCommandApi = config.commandApi ?? createProjectCommandApi(connection);
  const evidenceStore: EvidenceStore = config.evidenceStore;
  const registry: CheckRegistry = config.registry;
  const byteStore: CasByteStore = createCasByteStore(connection, config.casRoot);
  const now = config.now ?? (() => new Date().toISOString());
  const bundles = new Map<string, ReviewBundle>();
  let findingSeq = 0;

  /** Content-address arbitrary manifest/report bytes into the shared CAS. */
  function putManifestBytes(value: unknown): string {
    const bytes = Buffer.from(JSON.stringify(value), "utf8");
    return byteStore.putObject(bytes).contentHash;
  }

  function manifestBytesOf(input: Omit<ReviewBundle, "bundleRef">): Uint8Array {
    return Buffer.from(
      JSON.stringify({
        evidenceRefs: [...input.evidenceRefs],
        baselineRevision: {
          project_id: input.baselineRevision.project_id,
          revision_id: input.baselineRevision.revision_id,
        },
        ruleVersion: input.ruleVersion,
      }),
      "utf8",
    );
  }

  function putBundle(input: Omit<ReviewBundle, "bundleRef">): ReviewBundle {
    const bundleRef = byteStore.putObject(manifestBytesOf(input)).contentHash;
    const bundle: ReviewBundle = Object.freeze({
      bundleRef,
      evidenceRefs: Object.freeze([...input.evidenceRefs]),
      baselineRevision: Object.freeze({ ...input.baselineRevision }),
      ruleVersion: input.ruleVersion,
    });
    bundles.set(bundleRef, bundle);
    return bundle;
  }

  function getBundle(bundleRef: string): ReviewBundle | null {
    const cached = bundles.get(bundleRef);
    if (cached !== undefined) return cached;
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(byteStore.readObject(bundleRef)).toString("utf8"));
    } catch {
      return null;
    }
    const result = validateReviewBundle({ bundleRef, ...(parsed as object) });
    if (!result.valid || result.bundle === null) return null;
    bundles.set(bundleRef, result.bundle);
    return result.bundle;
  }

  function getReport(reportRef: string): string | null {
    try {
      return Buffer.from(byteStore.readObject(reportRef)).toString("utf8");
    } catch {
      return null;
    }
  }

  function requireBundle(bundleRef: string): ReviewBundle {
    const bundle = getBundle(bundleRef);
    if (bundle === null) {
      throw new ReviewChannelError(
        "bundle-not-found",
        `no review bundle for ${JSON.stringify(bundleRef)}`,
      );
    }
    return bundle;
  }

  function persistFinding(finding: VisualFinding): string {
    return putManifestBytes({
      kind: "visual_finding_report",
      version: 1,
      recordedAt: now(),
      finding,
      note: "review output is EVIDENCE, never project truth (AI-15/AI-16)",
    });
  }

  function mintFindingId(): string {
    findingSeq += 1;
    let id = `VF-${findingSeq}`;
    while (registry.has(id)) {
      findingSeq += 1;
      id = `VF-${findingSeq}`;
    }
    return id;
  }

  /**
   * Route a finding into the registry as an evidence-only advisory entry.
   *
   * A requested `fail-closed` gate is refused outright (evidence-only sources
   * are never a gate, AI-15). When `advice.checkId` names an ALREADY-registered
   * advisory entry the finding grounds on it (no duplicate registration); an
   * existing non-advisory entry with that id is refused.
   */
  function routeToRegistry(
    finding: VisualFinding,
    evidenceRef: string,
    note: string,
  ): { readonly entryId: string; readonly routedToExisting: boolean; readonly entry: CheckRegistryEntry } {
    const advice = finding.advice;
    if (advice?.gate === "fail-closed") {
      throw new ReviewChannelError(
        "fail-closed-forbidden",
        "a VisualFinding may never be registered fail-closed: " +
          `checkSource=${JSON.stringify(finding.checkSource)}` +
          (isEvidenceOnlyMeasurement(finding.checkSource) ? " is evidence-only (AI-15)" : ""),
      );
    }

    const requestedId = advice?.checkId;
    if (requestedId !== undefined && registry.has(requestedId)) {
      const existing = registry.get(requestedId);
      if (existing === undefined || existing.gate !== "advisory") {
        throw new ReviewChannelError(
          "routed-check-not-advisory",
          `the routed check ${JSON.stringify(requestedId)} is not an advisory registry entry; ` +
            "a VisualFinding may only ground on an existing advisory entry",
        );
      }
      return { entryId: existing.id, routedToExisting: true, entry: existing };
    }

    const entry: CheckRegistryEntry = {
      id: requestedId ?? mintFindingId(),
      "layer-tag": advice?.layerTag ?? "perceptual",
      measurement: finding.checkSource,
      gate: advice?.gate === "none" ? "none" : "advisory",
      confidence: advice?.confidence ?? "check",
      "evidence-ref": { casRef: evidenceRef, note },
    };
    const registration = registry.register([entry]);
    if (!registration.valid || registration.registered.length === 0) {
      throw new ReviewChannelError(
        "invalid-visual-finding",
        `the routed advisory entry was rejected by the registry: ${JSON.stringify(registration.issues)}`,
      );
    }
    return { entryId: entry.id, routedToExisting: false, entry: registration.registered[0]! };
  }

  function buildVerifierResult(
    entry: CheckRegistryEntry,
    shotId: string,
    finding: VisualFinding,
    observedValue: unknown,
  ): VerifierCheckResult {
    const advice = finding.advice;
    const paramPath = advice?.paramPath ?? "";
    const firstSegment = paramPath.split(".")[0];
    const paramFamily =
      advice?.paramFamily ??
      (firstSegment !== undefined && firstSegment.length > 0 ? firstSegment : paramPath);
    return {
      id: entry.id,
      "layer-tag": entry["layer-tag"],
      measurement: entry.measurement,
      gate: entry.gate,
      confidence: entry.confidence,
      "evidence-ref": entry["evidence-ref"],
      repair_target: {
        shot_id: shotId,
        param_path: paramPath,
        observed_value: observedValue,
        corrected_value: advice?.correctedValue,
        ...(paramFamily !== undefined ? { param_family: paramFamily } : {}),
      },
    };
  }

  return {
    putBundle,
    getBundle,
    getReport,

    async runIndependentReview(review: ReviewContext, authoring: AuthoringContextRef, bundleRef) {
      assertIndependentReviewContext(authoring, review);
      const bundle = requireBundle(bundleRef);

      const images = await config.materializer.materialize({
        projectId: bundle.baselineRevision.project_id,
        refs: bundle.evidenceRefs,
      });

      const raw = await config.model.review({
        projectId: bundle.baselineRevision.project_id,
        bundleRef,
        baselineRevision: bundle.baselineRevision,
        ruleVersion: bundle.ruleVersion,
        prompt: REVIEW_PROMPT,
        images,
        logicalPaidOperationId: `review:${bundleRef}`,
        sessionId: review.contextId,
      });

      const advice: Record<string, unknown> = { confidence: raw.confidence };
      if (raw.summary !== undefined) advice["summary"] = raw.summary;
      if (raw.paramPath !== undefined) advice["paramPath"] = raw.paramPath;
      if ("correctedValue" in raw) advice["correctedValue"] = raw.correctedValue;
      if (raw.paramFamily !== undefined) advice["paramFamily"] = raw.paramFamily;

      const candidate: VisualFinding = {
        baselineRevision: bundle.baselineRevision,
        evidenceRefs: bundle.evidenceRefs,
        checkSource: raw.checkSource,
        ruleVersion: bundle.ruleVersion,
        advice: Object.freeze(advice as NonNullable<VisualFinding["advice"]>),
      };
      const validated = validateVisualFinding(candidate);
      if (!validated.valid || validated.finding === null) {
        throw new ReviewChannelError(
          "invalid-visual-finding",
          `the model-produced finding is not a valid VisualFinding: ${JSON.stringify(validated.issues)}`,
        );
      }
      const reportRef = persistFinding(validated.finding);
      return { finding: validated.finding, reportRef };
    },

    async submitVisualFinding(bundleRef, finding, options) {
      const bundle = requireBundle(bundleRef);
      const validated = validateVisualFinding(finding);
      if (!validated.valid || validated.finding === null) {
        throw new ReviewChannelError(
          "invalid-visual-finding",
          `the finding is not a valid VisualFinding: ${JSON.stringify(validated.issues)}`,
        );
      }
      const valid = validated.finding;
      const projectId = bundle.baselineRevision.project_id;

      // The finding must be bound to the bundle it was produced under.
      if (
        valid.baselineRevision.project_id !== bundle.baselineRevision.project_id ||
        valid.baselineRevision.revision_id !== bundle.baselineRevision.revision_id
      ) {
        throw new ReviewChannelError(
          "finding-bundle-mismatch",
          `the finding baseline ${JSON.stringify(valid.baselineRevision)} does not match the bundle's ` +
            `${JSON.stringify(bundle.baselineRevision)}`,
        );
      }
      if (valid.ruleVersion !== bundle.ruleVersion) {
        throw new ReviewChannelError(
          "finding-bundle-mismatch",
          `the finding ruleVersion ${JSON.stringify(valid.ruleVersion)} does not match the bundle's ` +
            `${JSON.stringify(bundle.ruleVersion)}`,
        );
      }
      for (const ref of valid.evidenceRefs) {
        if (!bundle.evidenceRefs.includes(ref)) {
          throw new ReviewChannelError(
            "finding-bundle-mismatch",
            `the finding evidence ref ${JSON.stringify(ref)} is not part of the review bundle`,
          );
        }
      }

      // CAS head guard (R1): a finding anchored to a moved head is stale.
      const head: RevisionRecord | null = getLatestRevision(connection, projectId);
      if (head === null) {
        throw new ReviewChannelError(
          "baseline-revision-missing",
          `project ${JSON.stringify(projectId)} has no revision; the finding baseline cannot be verified`,
        );
      }
      if (head.revisionId !== valid.baselineRevision.revision_id) {
        throw new ReviewChannelError(
          "stale-revision",
          `the finding baseline ${JSON.stringify(valid.baselineRevision.revision_id)} is stale: the ` +
            `current head is ${JSON.stringify(head.revisionId)} (R1)`,
        );
      }

      // Resolve every evidence ref through the FP14 review path: only derived
      // (reference_eligible) images are admitted (a non-derived/raw image is
      // rejected as `ineligible`).
      const resolved = valid.evidenceRefs.map((ref) => {
        try {
          return evidenceStore.resolveEvidence({ projectId, ref, purpose: "review" });
        } catch (error) {
          throw new ReviewChannelError(
            "evidence-ineligible",
            `review evidence ${JSON.stringify(ref)} is ineligible: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      });
      const firstEvidence = resolved[0];
      if (firstEvidence === undefined) {
        throw new ReviewChannelError("evidence-ineligible", "the finding carries no evidence");
      }

      const reportRef = persistFinding(valid);
      const note = `bundle=${bundleRef} report=${reportRef} rule=${valid.ruleVersion}`;
      const { entryId, routedToExisting, entry } = routeToRegistry(
        valid,
        firstEvidence.ref,
        note,
      );

      // A located repair target (advice.paramPath) yields a bounded proposal —
      // but only when it resolves to a real observed value on a real Shot. A
      // model-proposed path that does not exist downgrades to "no proposal"
      // (the advisory entry still stands; the report is evidence, not truth).
      const paramPath = valid.advice?.paramPath;
      let proposal: RepairProposal | undefined;
      let proposalId: string | undefined;
      let verifierResult: VerifierCheckResult | undefined;

      const shotId = shotIdOf(firstEvidence.binding);
      if (paramPath !== undefined && shotId !== undefined) {
        const shot: ShotEntity | null = readShotEntity(connection, shotId);
        const observedValue = shot === null ? undefined : readValueAtPath(shot, paramPath);
        if (observedValue !== undefined) {
          verifierResult = buildVerifierResult(entry, shotId, valid, observedValue);
          proposal = generateRepairProposal(verifierResult, head);
          proposalId = computeContentHash(Buffer.from(JSON.stringify(proposal), "utf8"));
        }
      }

      const result: {
        registryEntryId: string;
        routedToExisting: boolean;
        reportRef: string;
        proposal?: RepairProposal;
        proposalId?: string;
        repairLoop?: RepairLoopResult;
        newRevision?: { project_id: string; revision_id: string };
      } = {
        registryEntryId: entryId,
        routedToExisting,
        reportRef,
        ...(proposal !== undefined ? { proposal } : {}),
        ...(proposalId !== undefined ? { proposalId } : {}),
      };

      if (options?.execute === true && proposal !== undefined && verifierResult !== undefined) {
        const policy = options.iterationPolicy ?? DEFAULT_REPAIR_ITERATION_POLICY;
        try {
          assertValidIterationPolicy(policy);
        } catch (error) {
          throw new ReviewChannelError(
            "invalid-iteration-policy",
            error instanceof Error ? error.message : String(error),
          );
        }
        if (options.reverify === undefined) {
          throw new ReviewChannelError(
            "repair-refused",
            "execute requires a reverify port: the bounded loop must re-observe after each execution (AI-16)",
          );
        }
        let loop: RepairLoopResult;
        try {
          loop = await runBoundedRepairLoop(verifierResult, policy, {
            projectId,
            ports: { connection, commands: commandApi, reverify: options.reverify },
            ...(options.acceptance !== undefined ? { acceptance: options.acceptance } : {}),
          });
        } catch (error) {
          if (error instanceof RepairExecutionError) {
            throw new ReviewChannelError(
              "repair-refused",
              `the bounded repair refused (${error.code}): ${error.message}`,
            );
          }
          throw error;
        }
        result.repairLoop = loop;
        const after = getLatestRevision(connection, projectId);
        if (loop.iterations_executed > 0 && after !== null && after.revisionId !== head.revisionId) {
          result.newRevision = { project_id: projectId, revision_id: after.revisionId };
        }
      }

      return Object.freeze(result) as SubmitVisualFindingResult;
    },
  };
}
