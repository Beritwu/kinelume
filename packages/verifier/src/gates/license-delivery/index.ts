// @motion/verifier/gates/license-delivery — FP29 license/attribution delivery gate.
//
// The fail-closed `delivery.license` check plus the advisory `delivery.license.use`
// check (ACR-FACTORY-FP29-001 §6 item 4). See ./contract.ts for the AI-14/AI-15
// gate-strength discipline.
export {
  LICENSE_DELIVERY_CHECK_IDS,
  LICENSE_LAYER_TAG,
  UNKNOWN_LICENSE_SENTINELS,
} from "./contract.js";
export type {
  BoundAssetLicenseView,
  LicenseCheckOutcome,
  LicenseDeliveryCheckId,
  LicenseEvidenceRef,
  LicenseGateDiagnostic,
  LicenseGateInput,
  LicenseGateResult,
  LicenseGateRun,
} from "./contract.js";
export {
  boundAssetSetRef,
  evaluateAndRegisterLicenseGate,
  evaluateLicenseDelivery,
  evaluateLicenseDeliveryCheck,
  evaluateLicenseUseCheck,
  isUnknownLicense,
  registerLicenseGateRun,
} from "./checks.js";
