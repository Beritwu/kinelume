// FP31-cost-events-paid-governance migration 008-cost-governance: the typed
// paid-resource accounting records.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-FP31-001.md
// §6 (APPROVED 2026-10-08) and reserved as migration 008 in
// docs/construction/VM-FACTORY-001/INDEX.md ("Migration number reservations").
// The ACR fixes the semantics; table names are adjustable at implementation
// (all names below use the ACR's names verbatim).
//
// Records (ACR §6.1): paid_call_intent, cost_estimate, approval, reservation,
// call_attempt, call_receipt, ledger_entry, cost_event. The two further tables
// `project_budget` and `cost_governance_event` are the storage realization of
// the ACR's own decided semantics — AC §6.3 "A new project's paid budget is 0"
// and "budgets are per currency", and §6.3(d) "the operation enters a
// cost-governance violation state" — not a schema decision outside the ACR.
//
// Written only by the Core single writer (AI-02): the tables are created here,
// but every write goes through packages/core/src/cost (there is no other write
// path). Money is stored as integer micros per ISO-4217 currency (ACR §6.2);
// no BLOB column and no floating-point amount exists (AI-10, PROOF_PROTOCOL
// §10's BLOB-absence check applies to this migration too).
//
// Append-only, never edited: 001-initial through 006-project-heads are DONE
// node artifacts. FP02 reserves 007; this file is 008 and must be integrated
// after 007 (INDEX.md "A migration number IS its execution order").
import type { Migration } from "./types.js";

export const migration008CostGovernance: Migration = {
  version: 8,
  name: "008-cost-governance",
  sql: `
CREATE TABLE paid_call_intent (
  intent_id TEXT NOT NULL PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  logical_paid_operation_id TEXT NOT NULL UNIQUE,
  canonical_request_hash TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  credential_alias TEXT NOT NULL,
  provider_idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE cost_estimate (
  estimate_id TEXT NOT NULL PRIMARY KEY,
  intent_id TEXT NOT NULL REFERENCES paid_call_intent(intent_id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  price_source_kind TEXT NOT NULL CHECK (price_source_kind IN ('PRICE_TABLE_SNAPSHOT', 'PROVIDER_QUOTE')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  pricing_version_or_date TEXT NOT NULL,
  unit_price_micros INTEGER NOT NULL CHECK (unit_price_micros >= 0),
  currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  estimated_amount_micros INTEGER NOT NULL CHECK (estimated_amount_micros >= 0),
  source_reference TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE approval (
  approval_id TEXT NOT NULL PRIMARY KEY,
  estimate_id TEXT NOT NULL REFERENCES cost_estimate(estimate_id),
  intent_id TEXT NOT NULL REFERENCES paid_call_intent(intent_id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  logical_paid_operation_id TEXT NOT NULL,
  approved_max_micros INTEGER NOT NULL CHECK (approved_max_micros >= 0),
  currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  approver_kind TEXT NOT NULL CHECK (approver_kind = 'local_human_operator'),
  approver_ref TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel = 'local_cli'),
  created_at TEXT NOT NULL
);

CREATE TABLE reservation (
  reservation_id TEXT NOT NULL PRIMARY KEY,
  approval_id TEXT NOT NULL UNIQUE REFERENCES approval(approval_id),
  intent_id TEXT NOT NULL REFERENCES paid_call_intent(intent_id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  amount_micros INTEGER NOT NULL CHECK (amount_micros >= 0),
  currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  state TEXT NOT NULL CHECK (state IN ('OPEN', 'SETTLED', 'RELEASED')),
  created_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE TABLE call_attempt (
  call_attempt_id TEXT NOT NULL PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservation(reservation_id),
  intent_id TEXT NOT NULL REFERENCES paid_call_intent(intent_id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  logical_paid_operation_id TEXT NOT NULL,
  provider_idempotency_key TEXT NOT NULL,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  state TEXT NOT NULL CHECK (state IN ('APPROVED', 'DISPATCHING', 'SUCCEEDED', 'FAILED_DEFINITE', 'UNKNOWN')),
  created_at TEXT NOT NULL,
  state_updated_at TEXT NOT NULL,
  UNIQUE (reservation_id, attempt_number)
);

CREATE TABLE call_receipt (
  receipt_id TEXT NOT NULL PRIMARY KEY,
  call_attempt_id TEXT NOT NULL UNIQUE REFERENCES call_attempt(call_attempt_id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  logical_paid_operation_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  amount_micros INTEGER NOT NULL CHECK (amount_micros >= 0),
  currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  receipt_reference TEXT,
  received_at TEXT NOT NULL
);

CREATE TABLE ledger_entry (
  ledger_entry_id TEXT NOT NULL PRIMARY KEY,
  call_attempt_id TEXT NOT NULL REFERENCES call_attempt(call_attempt_id),
  receipt_id TEXT NOT NULL REFERENCES call_receipt(receipt_id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  logical_paid_operation_id TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  amount_micros INTEGER NOT NULL CHECK (amount_micros >= 0),
  currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  settled_at TEXT NOT NULL
);

CREATE TABLE cost_event (
  event_id TEXT NOT NULL PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  logical_paid_operation_id TEXT NOT NULL,
  revision_id TEXT,
  shot_id TEXT,
  provider TEXT NOT NULL,
  unit TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  amount_micros INTEGER NOT NULL CHECK (amount_micros >= 0),
  currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  credential_alias TEXT NOT NULL,
  session_id TEXT NOT NULL,
  acceptance_ref TEXT,
  repair_round_ref TEXT,
  cache_event_ref TEXT,
  escalation_ref TEXT,
  occurred_at TEXT NOT NULL
);

CREATE TABLE project_budget (
  project_id TEXT NOT NULL REFERENCES projects(id),
  currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  amount_micros INTEGER NOT NULL CHECK (amount_micros >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, currency)
);

CREATE TABLE cost_governance_event (
  governance_event_id TEXT NOT NULL PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL CHECK (kind IN ('OVERRUN', 'DISPOSITION')),
  call_attempt_id TEXT REFERENCES call_attempt(call_attempt_id),
  ledger_entry_id TEXT REFERENCES ledger_entry(ledger_entry_id),
  note TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
`,
};
