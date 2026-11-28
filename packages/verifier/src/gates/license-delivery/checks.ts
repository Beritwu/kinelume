// FP29-derivative-license-binding — the license/attribution gate logic
// (ACR-FACTORY-FP29-001 §6 item 4; node document §6/§10).
//
// Pure and deterministic: no filesystem, no process, no network, no clock. It
// classifies the DECLARED `license`/`attribution` strings of the assets bound to
// the delivered Shot(s). It never infers a license from a filename or any
// provenance text (node §8 forbidden change), and it never reads license text as
// permission (`clean ≠ approval`, AI-14).
import type {
  CheckEvidenceRef,
  CheckGate,
  CheckRegistry,
  CheckRegistryEntry,
} from "../../registry/index.js";
import { sha256Ref, utf8Bytes } from "../../contact-sheet/sha256.js";
import {
  LICENSE_LAYER_TAG,
  UNKNOWN_LICENSE_SENTINELS,
  type BoundAssetLicenseView,
  type LicenseCheckOutcome,
  type LicenseGateInput,
  type LicenseGateResult,
  type LicenseGateRun,
} from "./contract.js";

/** A `sha256:` content address over the sorted bound-asset set (the evidence handle). */
export function boundAssetSetRef(boundAssets: readonly BoundAssetLicenseView[]): string {
  const refs = boundAssets.map((asset) => asset.assetRef).sort();
  return sha256Ref(utf8Bytes(JSON.stringify(refs)));
}

/** True when a declaration is absent/blank or a closed "unknown" sentinel. */
export function isUnknownLicense(license: string | null): boolean {
  if (license === null) {
    return true;
  }
  const trimmed = license.trim().toLowerCase();
  if (trimmed.length === 0) {
    return true;
  }
  return (UNKNOWN_LICENSE_SENTINELS as readonly string[]).includes(trimmed);
}

function hasAttribution(attribution: string | null): boolean {
  return attribution !== null && attribution.trim().length > 0;
}

function entry(
  id: LicenseGateResult["checkId"],
  gate: CheckGate,
  outcome: LicenseCheckOutcome,
  casRef: string,
): CheckRegistryEntry {
  return Object.freeze({
    id,
    "layer-tag": LICENSE_LAYER_TAG,
    measurement: "program",
    gate,
    confidence: outcome.confidence,
    "evidence-ref": Object.freeze({
      casRef,
      note: `${id} ${outcome.diagnostic.code}: ${outcome.diagnostic.message}`,
    } satisfies CheckEvidenceRef),
  });
}

function failClosed(code: string, message: string): LicenseCheckOutcome {
  return { verdict: "fail", confidence: "suspect", gate: "fail-closed", diagnostic: { code, message } };
}

function passClean(code: string, message: string): LicenseCheckOutcome {
  return { verdict: "pass", confidence: "clean", gate: "fail-closed", diagnostic: { code, message } };
}

/**
 * The fail-closed `delivery.license` check (ACR §6 item 4). Every bound asset
 * must carry a non-empty trimmed license that is not a closed "unknown" sentinel;
 * an unlicensed bound asset is an unambiguous specification violation and refuses
 * delivery. A delivered Shot that binds no asset is vacuously clean.
 */
export function evaluateLicenseDeliveryCheck(input: LicenseGateInput): LicenseCheckOutcome {
  const offending = input.boundAssets.filter((asset) => isUnknownLicense(asset.license));
  if (offending.length > 0) {
    const refs = offending.map((asset) => asset.assetRef).join(", ");
    return failClosed(
      "LICENSE_MISSING",
      `${offending.length} bound asset(s) carry no usable license declaration ` +
        `(missing, blank, or an "unknown"/"none"/"n/a" sentinel): ${refs}. ` +
        "An unlicensed bound asset is an unambiguous specification violation (ACR-FACTORY-FP29-001 §6 item 4).",
    );
  }
  return passClean(
    "LICENSE_OK",
    input.boundAssets.length === 0
      ? "no asset is bound to the delivered Shot; no license declaration is required"
      : `every one of the ${input.boundAssets.length} bound asset(s) declares a license`,
  );
}

/**
 * The advisory `delivery.license.use` check (ACR §6 item 4, AI-15). It flags what
 * involves judgement: a present license whose suitability cannot be established
 * (this gate interprets no license text and never infers permissions), and a
 * missing `attribution`, reported with the asset hash. It never blocks.
 */
export function evaluateLicenseUseCheck(input: LicenseGateInput): LicenseCheckOutcome {
  const gate: CheckGate = "advisory";
  if (input.boundAssets.length === 0) {
    return {
      verdict: "not-applicable",
      confidence: "n/a",
      gate,
      diagnostic: {
        code: "LICENSE_USE_NA",
        message: "no bound asset to review for license suitability",
      },
    };
  }
  const notes: string[] = [];
  for (const asset of input.boundAssets) {
    if (!isUnknownLicense(asset.license)) {
      notes.push(
        `suitability of license ${JSON.stringify(asset.license?.trim())} for the intended use ` +
          `is not established (advisory; this gate interprets no license text) for ${asset.assetRef}`,
      );
    }
    if (!hasAttribution(asset.attribution)) {
      notes.push(`no attribution declared for ${asset.assetRef} (advisory)`);
    }
  }
  if (notes.length === 0) {
    return {
      verdict: "pass",
      confidence: "clean",
      gate,
      diagnostic: {
        code: "LICENSE_USE_OK",
        message: `every bound asset declares a license and an attribution (${input.boundAssets.length})`,
      },
    };
  }
  return {
    verdict: "pass",
    confidence: "check",
    gate,
    diagnostic: { code: "LICENSE_USE_REVIEW", message: notes.join("; ") },
  };
}

/**
 * Evaluate the license delivery gate: the fail-closed `delivery.license` entry
 * plus the advisory `delivery.license.use` entry. Pure.
 */
export function evaluateLicenseDelivery(input: LicenseGateInput): LicenseGateRun {
  const licenseOutcome = evaluateLicenseDeliveryCheck(input);
  const useOutcome = evaluateLicenseUseCheck(input);
  const casRef = boundAssetSetRef(input.boundAssets);

  const results: LicenseGateResult[] = [
    {
      checkId: "delivery.license",
      entry: entry("delivery.license", "fail-closed", licenseOutcome, casRef),
      verdict: licenseOutcome.verdict,
      confidence: licenseOutcome.confidence,
      diagnostic: licenseOutcome.diagnostic,
    },
    {
      checkId: "delivery.license.use",
      entry: entry("delivery.license.use", "advisory", useOutcome, casRef),
      verdict: useOutcome.verdict,
      confidence: useOutcome.confidence,
      diagnostic: useOutcome.diagnostic,
    },
  ];

  const blockedBy = results
    .filter((result) => result.entry.gate === "fail-closed" && result.verdict === "fail")
    .map((result) => result.checkId);

  return {
    results: Object.freeze(results),
    entries: Object.freeze(results.map((result) => result.entry)),
    verdict: blockedBy.length > 0 ? "fail" : "pass",
    blockedBy: Object.freeze(blockedBy),
  };
}

/** Registers a license gate run's entries through the fail-closed registry API. */
export function registerLicenseGateRun(
  registry: CheckRegistry,
  run: LicenseGateRun,
): ReturnType<CheckRegistry["register"]> {
  return registry.register(run.entries);
}

/** Evaluate and register in one call, returning both the run and the write result. */
export function evaluateAndRegisterLicenseGate(
  input: LicenseGateInput,
  registry: CheckRegistry,
): { readonly run: LicenseGateRun; readonly registration: ReturnType<CheckRegistry["register"]> } {
  const run = evaluateLicenseDelivery(input);
  return { run, registration: registerLicenseGateRun(registry, run) };
}
