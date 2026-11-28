// FP12-measurement-producers — registry check coverage / traceability record.
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP12-001.md §6
// item 3 and node doc FP12-measurement-producers.md §6 item 3 / §10 ("every
// check in the registry traces to a producer or an explicit n/a rationale; a
// weakly-correlated check reports n/a, never a spurious pass").
//
// This module is pure data: it does not measure and does not judge. It maps each
// frozen registry check id to either the producer that supplies its facts, an
// explicit `n/a` rationale (no applicable producer for this artifact shape), or
// a structured `unavailable` rationale (a source the pinned kinocut 1.16.1
// PR-599 cannot reach without a second tool). A check is NEVER silently passed.
import {
  DELIVERY_CHECK_IDS,
  FAIL_CLOSED_CHECK_IDS,
  MOTION_MEASUREMENT_CHECK_IDS,
  MOTION_SAFETY_CHECK_IDS,
  PERCEPTUAL_MEASUREMENT_CHECK_IDS,
  type CheckEvidenceRef,
} from "@motion/verifier";

import type {
  CheckCoverageEntry,
  CheckCoverageStatus,
  MeasurementFactSet,
} from "./contract.js";

/** The layer-tag of each check-id family, for the coverage record. */
export const DELIVERY_LAYER_TAG = "delivery-container";
export const MOTION_LAYER_TAG = "motion";
export const PERCEPTUAL_LAYER_TAG = "perceptual";

/** Every check id the verifier registry can carry, in a stable order. */
export const REGISTRY_CHECK_IDS: readonly string[] = Object.freeze([
  ...DELIVERY_CHECK_IDS,
  ...MOTION_MEASUREMENT_CHECK_IDS,
  ...MOTION_SAFETY_CHECK_IDS,
  ...PERCEPTUAL_MEASUREMENT_CHECK_IDS,
]);

const FAIL_CLOSED_SET: ReadonlySet<string> = new Set(FAIL_CLOSED_CHECK_IDS);

function layerTagFor(checkId: string): string {
  if ((DELIVERY_CHECK_IDS as readonly string[]).includes(checkId)) return DELIVERY_LAYER_TAG;
  if (
    (MOTION_MEASUREMENT_CHECK_IDS as readonly string[]).includes(checkId) ||
    (MOTION_SAFETY_CHECK_IDS as readonly string[]).includes(checkId)
  ) {
    return MOTION_LAYER_TAG;
  }
  return PERCEPTUAL_LAYER_TAG;
}

/** `fail-closed` for the N06-02 subset, else `advisory` (the module definitions). */
function nominalGateFor(checkId: string): string {
  return FAIL_CLOSED_SET.has(checkId) ? "fail-closed" : "advisory";
}

/** A producer-backed mapping for one check id. */
interface ProducedMapping {
  readonly status: "produced";
  /** Which producer fact supplies the check. */
  readonly producer: string;
}

/** An explicit non-produced mapping (n/a or unavailable). */
interface NonProducedMapping {
  readonly status: "n/a" | "unavailable";
  readonly reason: string;
}

type CheckMapping = ProducedMapping | NonProducedMapping;

const CONTAINER_PRODUCER = "container-probe (FP05 kinocut exact probe)";
const FRAME_PRODUCER = "frame-producer (kinocut frame extraction + in-process decode)";
const AUDIO_PRODUCER =
  "audio-producer (FP24: kinocut mix-audio + video-quality-check + audio-waveform)";

/** P10 needs per-cue segmentation FP24 does not have; the overall level is measured. */
const AUDIO_CUE_NA =
  "P10 needs per-cue segmentation, which kinocut 1.16.1 PR-599 does not expose; the overall peak level is measured (audio-producer) but a per-cue presence floor cannot be judged without segmentation (never a spurious pass)";

/**
 * The static traceability map. Every registry check id appears exactly once.
 *
 * The `unavailable` rows name a source the pinned kinocut 1.16.1 PR-599 cannot
 * reach; the node explicitly forbids adding a tool to close them, so they stay
 * `unavailable` rather than degrading to a pass.
 */
const CHECK_MAPPINGS: Readonly<Record<string, CheckMapping>> = Object.freeze({
  // Delivery/Container: container-probe facts (D12 also uses the frame producer).
  D1: { status: "produced", producer: CONTAINER_PRODUCER },
  D2: { status: "produced", producer: CONTAINER_PRODUCER },
  D3: { status: "produced", producer: CONTAINER_PRODUCER },
  D4: { status: "produced", producer: CONTAINER_PRODUCER },
  D5: { status: "produced", producer: CONTAINER_PRODUCER },
  D6: { status: "produced", producer: CONTAINER_PRODUCER },
  D7: {
    status: "produced",
    producer: `${AUDIO_PRODUCER} (per-stream durations; video from frame_count/fps, audio from audio-waveform)`,
  },
  D8: { status: "produced", producer: CONTAINER_PRODUCER },
  D9: { status: "produced", producer: CONTAINER_PRODUCER },
  D10: { status: "produced", producer: `${AUDIO_PRODUCER} (integrated loudness)` },
  D11: { status: "produced", producer: `${AUDIO_PRODUCER} (true peak)` },
  D12: {
    status: "produced",
    producer: `${FRAME_PRODUCER} (black-frame spans) + ${AUDIO_PRODUCER} (silence ranges)`,
  },
  D13: {
    status: "n/a",
    reason: "no masking/delivery-warning source exists for this artifact shape",
  },

  // Motion measurement (advisory): only M9 has an applicable frame-data producer.
  M1: {
    status: "n/a",
    reason:
      "no per-frame motioner-unit series is exposed through kinocut 1.16.1 PR-599; a synthetic series would risk a spurious pass",
  },
  M2: {
    status: "n/a",
    reason:
      "no per-frame motioner-unit series is exposed through kinocut 1.16.1 PR-599; duplicate/freeze spans feed M9 instead",
  },
  M3: {
    status: "n/a",
    reason: "no per-frame motioner-unit series is exposed through kinocut 1.16.1 PR-599",
  },
  M4: {
    status: "n/a",
    reason: "no per-frame motioner-unit series is exposed through kinocut 1.16.1 PR-599",
  },
  M5: {
    status: "n/a",
    reason: "no per-frame motioner-unit series is exposed through kinocut 1.16.1 PR-599",
  },
  M6: {
    status: "n/a",
    reason: "no hand-off plan is supplied; the hand-off jump cannot be judged",
  },
  M7: {
    status: "n/a",
    reason: "no per-frame motioner-unit series is exposed through kinocut 1.16.1 PR-599",
  },
  M9: {
    status: "produced",
    producer: `${FRAME_PRODUCER} (duplicate/static frame spans)`,
  },
  M10: {
    status: "n/a",
    reason: "no per-frame motioner-unit series is exposed through kinocut 1.16.1 PR-599",
  },
  M12: {
    status: "n/a",
    reason: "no word-level anchors are supplied; nothing to judge",
  },

  // Motion-safety.
  M8: {
    status: "produced",
    producer: `${AUDIO_PRODUCER} (A/V stream-duration offset; a duration-sync proxy, labelled honestly)`,
  },
  M11: {
    status: "unavailable",
    reason:
      "the photosensitivity red-line verdict comes from the FFmpeg photosensitivity detector, which kinocut 1.16.1 PR-599 does not expose; adding a second tool is forbidden (I-13), so M11 stays unavailable (never a pass). The frame producer's luminance flash events are recorded as supporting evidence only",
  },

  // Perceptual.
  P1: {
    status: "n/a",
    reason: "no reference_eligible reference is supplied; reference comparison is refused (ARCHITECTURE.md §7-7)",
  },
  P2: {
    status: "n/a",
    reason: "no reference_eligible reference is supplied; reference comparison is refused (ARCHITECTURE.md §7-7)",
  },
  P3: {
    status: "n/a",
    reason: "no reference_eligible reference is supplied; reference comparison is refused (ARCHITECTURE.md §7-7)",
  },
  P5: {
    status: "produced",
    producer: `${FRAME_PRODUCER} (per-frame luma spread)`,
  },
  P10: { status: "n/a", reason: AUDIO_CUE_NA },
});

/**
 * Assert the static map covers every frozen registry check id exactly once.
 *
 * Fails closed (throws) rather than returning a partial record, so a new registry
 * check id cannot silently escape the traceability requirement.
 */
export function assertRegistryCoverageComplete(): void {
  const missing = REGISTRY_CHECK_IDS.filter((id) => CHECK_MAPPINGS[id] === undefined);
  if (missing.length > 0) {
    throw new Error(
      `measurement coverage map is missing registry check id(s): ${missing.join(", ")}`,
    );
  }
}

function evidenceFor(status: CheckCoverageStatus, facts: MeasurementFactSet): CheckEvidenceRef | undefined {
  return status === "produced" ? facts.evidenceRef : undefined;
}

/** FP51-FIX-01 part B: checks whose facts come from the frame producer. */
const FRAME_FED_CHECK_IDS: ReadonlySet<string> = new Set(["D12", "M9", "P5"]);

/**
 * Build the traceability record for one measured artifact.
 *
 * When `facts` is `null` (container/frame measurement was unavailable) every
 * check that WOULD have been produced degrades to `unavailable` with the shared
 * reason; a check that has no applicable producer at all stays `n/a`. No check
 * is ever emitted as `produced` without an evidence handle.
 */
export function buildCheckCoverage(
  facts: MeasurementFactSet | null,
  unavailableReason: string | null,
): readonly CheckCoverageEntry[] {
  assertRegistryCoverageComplete();
  const entries: CheckCoverageEntry[] = [];

  for (const checkId of REGISTRY_CHECK_IDS) {
    const mapping = CHECK_MAPPINGS[checkId];
    if (mapping === undefined) {
      throw new Error(`measurement coverage map is missing registry check id ${checkId}`);
    }
    const layerTag = layerTagFor(checkId);
    const gate = nominalGateFor(checkId);

    if (mapping.status === "produced") {
      if (facts !== null) {
        // FP51-FIX-01 part B: frame measurement failed while the container and
        // audio facts were produced. The frame-fed checks are `n/a` with the
        // structured reason; they are never passed on the strength of facts
        // that were not measured.
        if (FRAME_FED_CHECK_IDS.has(checkId) && facts.frames === null) {
          entries.push(
            Object.freeze({
              checkId,
              layerTag,
              gate,
              status: "n/a" as const,
              reason:
                facts.frameUnavailableReason ??
                "frame-level measurement was unavailable; the frame-fed check is not measured (never a pass)",
            }),
          );
          continue;
        }
        const evidence = evidenceFor("produced", facts);
        entries.push(
          Object.freeze({
            checkId,
            layerTag,
            gate,
            status: "produced" as const,
            producer: mapping.producer,
            ...(evidence !== undefined ? { evidenceRef: evidence } : {}),
          }),
        );
      } else {
        entries.push(
          Object.freeze({
            checkId,
            layerTag,
            gate,
            status: "unavailable" as const,
            reason:
              unavailableReason ??
              "the artifact could not be measured through the kinocut transport; the check is unavailable, not passed",
          }),
        );
      }
      continue;
    }

    entries.push(
      Object.freeze({
        checkId,
        layerTag,
        gate,
        status: mapping.status,
        reason: mapping.reason,
      }),
    );
  }

  return Object.freeze(entries);
}
