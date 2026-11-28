// N06-02-deterministic-delivery-qa-gate — M11 photosensitivity safety red line.
//
// M11 is the one Motion check that AI-15 keeps unconditionally fail-closed
// (13 §3.2 "保留 hard", §5.2 "MUST, fail-closed (安全红线)"). The gate enforces
// the upstream detector's red-line verdict with NO exemption path: the input
// type carries no exemption/override field by construction, so a declared
// artwork exemption cannot reach this code and cannot suppress a FAIL.

import type { CheckOutcome, PhotosensitivityFacts } from "./contract.js";

/**
 * Classify M11 from photosensitivity facts.
 *
 * - no measurement ⇒ `not-applicable` / `confidence=n/a`.
 * - red line exceeded ⇒ `fail` / `suspect` / `errorClass=safety-redline`,
 *   unconditionally.
 * - otherwise ⇒ `pass` / `clean`.
 */
export function checkM11(facts: PhotosensitivityFacts | null): CheckOutcome {
  const gate = "fail-closed" as const;
  if (facts === null) {
    return {
      verdict: "not-applicable",
      confidence: "n/a",
      gate,
      diagnostic: { code: "M11_UNMEASURED", message: "photosensitivity was not measured" },
    };
  }
  if (facts.redlineExceeded) {
    return {
      verdict: "fail",
      confidence: "suspect",
      gate,
      errorClass: "safety-redline",
      diagnostic: {
        code: "M11_PHOTOSENSITIVITY_REDLINE",
        message: `photosensitivity red line exceeded (${facts.events.length} flash event(s)); safety red line is not exemptible`,
      },
    };
  }
  return {
    verdict: "pass",
    confidence: "clean",
    gate,
    diagnostic: {
      code: "M11_OK",
      message: `no photosensitivity red line (${facts.events.length} flash event(s) below the red line)`,
    },
  };
}
