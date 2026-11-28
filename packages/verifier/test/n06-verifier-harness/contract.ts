// N06-06-verifier-test-harness — sample-set / classification-report contracts.
//
// Reuses the N06-01..N06-05 public contracts; declares only test-harness-local
// data shapes (node §9 `VerifierSampleCase` / `ClassificationReport`). This module
// is pure test infrastructure: it imports the verifier's public entry points and
// never touches production behaviour.

import type { CheckConfidence, CheckGate, CheckRegistryEntry } from "../../src/registry/index.js";
import type { DeliveryGateInput, FrameRate } from "../../src/gates/delivery-container/index.js";
import type { MotionSafetyInput } from "../../src/gates/motion-safety/index.js";
import type { MotionMeasurementInput } from "../../src/measurement/motion/index.js";
import type { PerceptualMeasurementInput } from "../../src/measurement/perceptual/index.js";
import type {
  ContactSheetFrameSource,
  ContactSheetRequest,
  ContactSheetResult,
} from "../../src/contact-sheet/index.js";
import type { IntentGatingResult, IntentManifest } from "../../src/intent-manifest/index.js";

/** The six sample categories required by node §6. */
export const SAMPLE_CATEGORIES = [
  "known-good",
  "known-bad-spec",
  "known-bad-safety",
  "advisory-not-blocking",
  "whitelist-hit",
  "contact-sheet",
] as const;

/** One member of {@link SAMPLE_CATEGORIES}. */
export type SampleCategory = (typeof SAMPLE_CATEGORIES)[number];

/** One expected raw registry outcome, compared field-by-field (AI-14). */
export interface ExpectedCheck {
  readonly checkId: string;
  readonly gate: CheckGate;
  readonly confidence: CheckConfidence;
}

/** The expected classification of one sample (node §9 `expectedClassification`). */
export interface ExpectedClassification {
  /** Expected release-blocking decision of the whole run. */
  readonly blocked: boolean;
  /** Expected per-check raw outcome; unlisted registered ids are not compared. */
  readonly checks: readonly ExpectedCheck[];
  /** When `true`, every registered entry must carry `confidence=clean`. */
  readonly allClean?: boolean;
}

/** Optional intent-gating step of a scenario. */
export interface ScenarioGating {
  readonly manifest: IntentManifest | null;
  readonly frameRate: FrameRate;
  readonly antiPptGate?: boolean;
}

/** Optional contact-sheet step of a scenario. */
export interface ScenarioContactSheet {
  readonly request: ContactSheetRequest;
  readonly frameSource: ContactSheetFrameSource;
}

/** The executable inputs of one sample; each layer is optional. */
export interface VerifierScenario {
  readonly delivery?: DeliveryGateInput;
  readonly motionSafety?: MotionSafetyInput;
  readonly motionMeasurement?: MotionMeasurementInput;
  readonly perceptualMeasurement?: PerceptualMeasurementInput;
  readonly gating?: ScenarioGating;
  readonly contactSheet?: ScenarioContactSheet;
}

/**
 * One known-good / known-bad sample (node §9 `VerifierSampleCase`).
 *
 * `inputArtifactRef` is the N02 AI-11 CAS handle the sample's evidence points at;
 * `intentManifest` mirrors the optional whitelist declaration of node §9.
 */
export interface VerifierSampleCase {
  readonly caseId: string;
  readonly category: SampleCategory;
  readonly inputArtifactRef: string;
  readonly intentManifest?: IntentManifest | null;
  readonly expectedClassification: ExpectedClassification;
  readonly scenario: VerifierScenario;
}

/** One expected-vs-actual difference. */
export interface ClassificationMismatch {
  readonly field: string;
  readonly expected: unknown;
  readonly actual: unknown;
}

/**
 * The classification report for one sample (node §9 `ClassificationReport`).
 *
 * `actualResults` is the raw registry read-back (AI-14 `clean ≠ approval`); the
 * `blocked` flag is the harness-local release decision computed from the
 * fail-closed gate verdicts and any advisory→fail-closed promotion only (AI-15:
 * advisory FAIL never blocks).
 */
export interface ClassificationReport {
  readonly caseId: string;
  readonly category: SampleCategory;
  readonly actualResults: readonly CheckRegistryEntry[];
  readonly blocked: boolean;
  readonly expectedBlocked: boolean;
  /** The fail-closed check ids that produced the block decision. */
  readonly blockingCheckIds: readonly string[];
  readonly matchesExpected: boolean;
  readonly mismatches: readonly ClassificationMismatch[];
  readonly gating?: IntentGatingResult;
  readonly contactSheet?: ContactSheetResult;
  readonly contactSheetRegistered: boolean;
}

/** Aggregate raw counts over the whole sample suite (node §11.1). */
export interface SuiteReport {
  readonly reports: readonly ClassificationReport[];
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
}
