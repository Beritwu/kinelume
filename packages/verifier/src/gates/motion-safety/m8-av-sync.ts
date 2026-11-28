// N06-02-deterministic-delivery-qa-gate — M8 A/V sync with deterministic tolerance.
//
// M8 is fail-closed, but only via a deterministic tolerance and with a
// weak-correlation downgrade, so it never fabricates a pass and never fails an
// unreadable signal (13 §3.2/§6.3):
//   toleranceMs = max(12, 500 / fps)
//
// Unit note (node §12): `fps` is frames/second, so `500 / fps` is milliseconds
// equal to half a frame duration, and `12` is a floor in milliseconds. This is
// unit-consistent with the N04 Browser Runtime frame contract `frame = f(t)`
// (AI-06) — a frame is a well-defined time span — so the formula is applied
// verbatim and no ACR is triggered.
//
// Weak correlation ⇒ `confidence=n/a` and `verdict=not-applicable`: the offset
// is not judged, and this must not be reported as a pass or a failure.

import type { CheckOutcome, FrameRate, MotionSafetyFacts } from "./contract.js";

const EPS = 1e-9;

/** The frozen M8 tolerance formula `max(12ms, 500/fps)` (13 §3.2/§6.3). */
export function m8ToleranceMs(frameRate: FrameRate): number {
  const fps = frameRate.numerator / frameRate.denominator;
  return Math.max(12, 500 / fps);
}

/**
 * Classify M8 from A/V sync facts.
 *
 * - no measurement ⇒ `not-applicable` / `confidence=n/a`.
 * - weak correlation ⇒ `not-applicable` / `confidence=n/a` (never FAIL).
 * - strong correlation, `|offsetMs| > tolerance` ⇒ `fail` / `suspect` /
 *   `errorClass=render-deviation`.
 * - strong correlation within tolerance ⇒ `pass` / `clean`.
 */
export function checkM8(facts: MotionSafetyFacts, frameRate: FrameRate): CheckOutcome {
  const gate = "fail-closed" as const;
  const avSync = facts.avSync;
  if (avSync === null) {
    return {
      verdict: "not-applicable",
      confidence: "n/a",
      gate,
      diagnostic: { code: "M8_UNMEASURED", message: "A/V sync was not measured" },
    };
  }
  if (avSync.confidence === "weak") {
    return {
      verdict: "not-applicable",
      confidence: "n/a",
      gate,
      diagnostic: {
        code: "M8_WEAK_CORRELATION",
        message:
          "A/V correlation is weak; offset is not reliably judgeable, downgraded to n/a (not a pass, not a fail)",
      },
    };
  }
  const toleranceMs = m8ToleranceMs(frameRate);
  const magnitude = Math.abs(avSync.offsetMs);
  if (magnitude > toleranceMs + EPS) {
    return {
      verdict: "fail",
      confidence: "suspect",
      gate,
      errorClass: "render-deviation",
      diagnostic: {
        code: "M8_AV_SYNC_EXCEEDS_TOLERANCE",
        message: `A/V offset ${avSync.offsetMs}ms exceeds tolerance ${toleranceMs}ms (max(12, 500/fps))`,
      },
    };
  }
  return {
    verdict: "pass",
    confidence: "clean",
    gate,
    diagnostic: {
      code: "M8_OK",
      message: `A/V offset ${avSync.offsetMs}ms within tolerance ${toleranceMs}ms (max(12, 500/fps))`,
    },
  };
}
