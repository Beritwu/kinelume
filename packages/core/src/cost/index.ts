// FP31 cost governance — public surface.
//
// The Core single-writer module behind ACR-FACTORY-FP31-001 (APPROVED
// 2026-10-08) and node document FP31-cost-events-paid-governance.md. It owns
// paid-call intent, estimate, local-human approval, atomic budget reservation,
// the persistent call state machine, receipt, ledger and the typed cost event;
// it owns no acceptance, repair, cache or escalation business fact and adds no
// AI-12 edge kind (ACR §6.1/§6.8).
//
// Consumed by FP47 (gateway calls intent -> estimate -> budget check/approval
// lookup before any socket, drives the state machine, settles receipts) and by
// the local CLI approval channel implemented here. No MCP tool exposes any of
// these functions (I-1/I-2; ACR §6.4).
export {
  computeCanonicalRequestHash,
  createCostGovernanceApi,
  deriveProviderIdempotencyKey,
} from "./api.js";
export type { CostGovernanceApiOptions } from "./api.js";
export {
  AlreadyReservedError,
  AlreadySettledError,
  ApprovalInvalidError,
  ApprovalRequiredError,
  ApprovedMaxBelowEstimateError,
  CostConfigValidationError,
  CostGovernanceError,
  CostGovernanceViolationError,
  CostProjectNotFoundError,
  CurrencyMismatchError,
  EstimateMissingError,
  EstimateSupersededError,
  InsufficientBudgetError,
  InvalidCallStateError,
  MoneyValidationError,
  PaidOperationIdentityConflictError,
  UnknownRequiresReconciliationError,
} from "./errors.js";
export type { CostGovernanceErrorCode } from "./errors.js";
export {
  ISO_4217_PATTERN,
  addMoney,
  assertMoney,
  formatMoney,
  isMoney,
  subtractMoney,
} from "./money.js";
export type { Money } from "./money.js";
export { createCredentialAliasStore } from "./credentials.js";
export type { CredentialAliasStore } from "./credentials.js";
export { readCostGovernanceConfigFile } from "./config.js";
export type { CostGovernanceConfigFile } from "./config.js";
export { runCostCli } from "./cli/run.js";
export type { CostCliIo, CostCliOptions } from "./cli/run.js";
export type {
  ApprovalEntity,
  CallAttemptEntity,
  CallReceiptEntity,
  CallState,
  CostEstimateEntity,
  CostEventEntity,
  CostEventInput,
  CostGovernanceApi,
  EstimateRequestInput,
  LedgerEntryEntity,
  OperatorApprovalDecision,
  PaidCallIntentEntity,
  PriceSourceInput,
  PriceSourceKind,
  ProjectCostSummary,
  ProjectCurrencyCosts,
  ReceiptInput,
  ReconcileDisposition,
  ReservationEntity,
  ReservationState,
} from "./contract.js";
