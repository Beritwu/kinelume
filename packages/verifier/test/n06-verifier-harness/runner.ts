// N06-06-verifier-test-harness — classification runner.
//
// Runs one sample scenario through the real N06-01..N06-05 implementations,
// computes the release-blocking decision, and compares the raw registry read-back
// against the sample's expected classification (node §6/§9/§10/§11).
//
// The block decision is deliberately fail-closed-scoped (AI-15): only a failed
// fail-closed check, or an explicit advisory→fail-closed promotion (M9 anti-PPT),
// may block. An advisory FAIL is recorded but never blocks.

import {
  createCheckRegistry,
  validateCheckRegistryEntry,
  type CheckRegistrationResult,
  type CheckRegistryEntry,
} from "../../src/registry/index.js";
import { evaluateAndRegisterDeliveryGate } from "../../src/gates/delivery-container/index.js";
import { evaluateAndRegisterMotionSafety } from "../../src/gates/motion-safety/index.js";
import { evaluateAndRegisterMotionMeasurement } from "../../src/measurement/motion/index.js";
import { evaluateAndRegisterPerceptualMeasurement } from "../../src/measurement/perceptual/index.js";
import {
  evaluateIntentGating,
  type AdvisoryGateCandidate,
  type IntentGatingResult,
} from "../../src/intent-manifest/index.js";
import { generateContactSheet, type ContactSheetResult } from "../../src/contact-sheet/index.js";
import type {
  ClassificationMismatch,
  ClassificationReport,
  SuiteReport,
  VerifierSampleCase,
  VerifierScenario,
} from "./contract.js";
import { VERIFIER_SAMPLE_SET } from "./samples.js";

/** The raw outcome of running one sample scenario. */
export interface VerificationRunActual {
  readonly entries: readonly CheckRegistryEntry[];
  readonly blocked: boolean;
  readonly blockingCheckIds: readonly string[];
  readonly gating?: IntentGatingResult;
  readonly contactSheet?: ContactSheetResult;
  readonly contactSheetRegistered: boolean;
}

function assertCleanRegistration(layer: string, registration: CheckRegistrationResult): void {
  if (registration.valid) {
    return;
  }
  const detail = registration.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ");
  throw new Error(`N06-06 harness: ${layer} registration was rejected fail-closed: ${detail}`);
}

/**
 * Run one scenario through N06-01..N06-05.
 *
 * Registration is fail-closed through the N06-01 registry; a partially-written
 * check table cannot occur. Advisory measurement results feed the N06-04 gate (a
 * contact sheet, when requested, is written back as a `P11` evidence entry).
 */
export function runVerification(scenario: VerifierScenario): VerificationRunActual {
  const registry = createCheckRegistry();
  const blockingCheckIds: string[] = [];
  const advisoryCandidates: AdvisoryGateCandidate[] = [];

  if (scenario.delivery !== undefined) {
    const { run, registration } = evaluateAndRegisterDeliveryGate(scenario.delivery, registry);
    assertCleanRegistration("delivery", registration);
    if (run.verdict === "fail") {
      blockingCheckIds.push(...run.blockedBy);
    }
  }

  if (scenario.motionSafety !== undefined) {
    const { run, registration } = evaluateAndRegisterMotionSafety(scenario.motionSafety, registry);
    assertCleanRegistration("motion-safety", registration);
    if (run.verdict === "fail") {
      blockingCheckIds.push(...run.blockedBy);
    }
  }

  if (scenario.motionMeasurement !== undefined) {
    const { run, registration } = evaluateAndRegisterMotionMeasurement(
      scenario.motionMeasurement,
      registry,
    );
    assertCleanRegistration("motion-measurement", registration);
    for (const result of run.results) {
      advisoryCandidates.push({ entry: result.entry, frameRefs: result.frameRefs });
    }
  }

  if (scenario.perceptualMeasurement !== undefined) {
    const { run, registration } = evaluateAndRegisterPerceptualMeasurement(
      scenario.perceptualMeasurement,
      registry,
    );
    assertCleanRegistration("perceptual-measurement", registration);
    for (const result of run.results) {
      advisoryCandidates.push({ entry: result.entry, frameRefs: result.frameRefs });
    }
  }

  let blocked = blockingCheckIds.length > 0;

  let gating: IntentGatingResult | undefined;
  if (scenario.gating !== undefined) {
    gating = evaluateIntentGating({
      manifest: scenario.gating.manifest,
      frameRate: scenario.gating.frameRate,
      advisoryResults: advisoryCandidates,
      ...(scenario.gating.antiPptGate === undefined
        ? {}
        : { antiPptGate: scenario.gating.antiPptGate }),
    });
    for (const decision of gating.decisions) {
      // Only an advisory check escalated to fail-closed (M9 anti-PPT) can block
      // here; a fail-closed check that already passed must not.
      if (decision.effectiveGate === "fail-closed" && decision.originalEntry.gate === "advisory") {
        if (!blockingCheckIds.includes(decision.checkId)) {
          blockingCheckIds.push(decision.checkId);
        }
        blocked = true;
      }
    }
  }

  let contactSheet: ContactSheetResult | undefined;
  let contactSheetRegistered = false;
  if (scenario.contactSheet !== undefined) {
    contactSheet = generateContactSheet(
      scenario.contactSheet.request,
      scenario.contactSheet.frameSource,
    );
    const validation = validateCheckRegistryEntry({
      id: "P11",
      "layer-tag": "perceptual",
      measurement: "program",
      gate: "advisory",
      confidence: "n/a",
      "evidence-ref": contactSheet.evidenceRef,
    });
    if (validation.valid && validation.entry !== null) {
      contactSheetRegistered = registry.register([validation.entry]).valid;
    }
  }

  return {
    entries: registry.list(),
    blocked,
    blockingCheckIds: Object.freeze([...blockingCheckIds]),
    contactSheetRegistered,
    ...(gating === undefined ? {} : { gating }),
    ...(contactSheet === undefined ? {} : { contactSheet }),
  };
}

/**
 * Compare one run against the sample's expected classification.
 *
 * Also enforces the AI-15 invariant over the whole registry: no Motion/Perceptual
 * measurement entry may carry a gate other than `advisory` (M8/M11 are the N06-02
 * motion-safety owners and are excluded).
 */
export function classifySample(
  sample: VerifierSampleCase,
  actual: VerificationRunActual,
): ClassificationReport {
  const mismatches: ClassificationMismatch[] = [];
  const expected = sample.expectedClassification;

  if (actual.blocked !== expected.blocked) {
    mismatches.push({ field: "blocked", expected: expected.blocked, actual: actual.blocked });
  }

  for (const check of expected.checks) {
    const entry = actual.entries.find((candidate) => candidate.id === check.checkId);
    if (entry === undefined) {
      mismatches.push({ field: `checks.${check.checkId}.present`, expected: true, actual: false });
      continue;
    }
    if (entry.gate !== check.gate) {
      mismatches.push({
        field: `checks.${check.checkId}.gate`,
        expected: check.gate,
        actual: entry.gate,
      });
    }
    if (entry.confidence !== check.confidence) {
      mismatches.push({
        field: `checks.${check.checkId}.confidence`,
        expected: check.confidence,
        actual: entry.confidence,
      });
    }
  }

  if (expected.allClean === true) {
    for (const entry of actual.entries) {
      if (entry.confidence !== "clean") {
        mismatches.push({
          field: `checks.${entry.id}.confidence(known-good)`,
          expected: "clean",
          actual: entry.confidence,
        });
      }
    }
  }

  for (const entry of actual.entries) {
    const advisoryLayer = entry["layer-tag"] === "motion" || entry["layer-tag"] === "perceptual";
    if (advisoryLayer && entry.id !== "M8" && entry.id !== "M11" && entry.gate !== "advisory") {
      mismatches.push({
        field: `checks.${entry.id}.gate(AI-15)`,
        expected: "advisory",
        actual: entry.gate,
      });
    }
  }

  return {
    caseId: sample.caseId,
    category: sample.category,
    actualResults: actual.entries,
    blocked: actual.blocked,
    expectedBlocked: expected.blocked,
    blockingCheckIds: actual.blockingCheckIds,
    matchesExpected: mismatches.length === 0,
    mismatches: Object.freeze(mismatches),
    contactSheetRegistered: actual.contactSheetRegistered,
    ...(actual.gating === undefined ? {} : { gating: actual.gating }),
    ...(actual.contactSheet === undefined ? {} : { contactSheet: actual.contactSheet }),
  };
}

/** Run the whole sample set and return per-sample reports plus raw counts. */
export function runSampleSuite(
  samples: readonly VerifierSampleCase[] = VERIFIER_SAMPLE_SET,
): SuiteReport {
  const reports = samples.map((sample) => classifySample(sample, runVerification(sample.scenario)));
  const passed = reports.filter((report) => report.matchesExpected).length;
  return {
    reports: Object.freeze(reports),
    total: reports.length,
    passed,
    failed: reports.length - passed,
  };
}

/** The report for one sample id, or `undefined`. */
export function reportById(suite: SuiteReport, caseId: string): ClassificationReport | undefined {
  return suite.reports.find((report) => report.caseId === caseId);
}
