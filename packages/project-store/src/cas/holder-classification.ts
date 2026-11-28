// FP53-cas-reachability-gc (ACR-SCENE-STUDIO-001 §2.3): Exhaustive classification
// of every (table, column) in the fully migrated SQLite schema (migrations 001..019).
//
// If any future migration introduces a table or column absent from this list,
// `computeCasReachability` reports it in `unclassifiedColumns` and
// `collectUnreachableCas` fails closed (`cas-gc-unclassified-holder`) without
// deleting a single row or byte.

export type CasHolderClass =
  /** Metadata table of the CAS store itself (`cas_objects.content_hash`). */
  | "cas-catalog"
  /** Direct `sha256:<64hex>` content hash reference column. */
  | "direct-ref"
  /** Category registry naming a `sha256:<64hex>` object (`cas_assets`, etc.). */
  | "registry"
  /** Polymorphic, JSON, or free-text column conservatively scanned for `sha256:` or bare 64-hex tokens. */
  | "embedded-or-polymorphic"
  /** Non-CAS scalar/id/counter/timestamp/enum column (with a recorded reason). Note: TEXT columns are still conservatively token-scanned! */
  | "never-ref";

export type CasRefEncoding = "sha256-prefixed" | "prefixed-or-bare" | "none";

export interface CasColumnClassification {
  readonly table: string;
  readonly column: string;
  readonly holderClass: CasHolderClass;
  readonly encoding: CasRefEncoding;
  readonly reason: string;
}

const direct = (table: string, column: string, reason: string): CasColumnClassification => ({
  table,
  column,
  holderClass: "direct-ref",
  encoding: "sha256-prefixed",
  reason,
});

const registry = (table: string, column: string, reason: string): CasColumnClassification => ({
  table,
  column,
  holderClass: "registry",
  encoding: "sha256-prefixed",
  reason,
});

const embedded = (
  table: string,
  column: string,
  reason: string,
  encoding: "sha256-prefixed" | "prefixed-or-bare" = "prefixed-or-bare",
): CasColumnClassification => ({
  table,
  column,
  holderClass: "embedded-or-polymorphic",
  encoding,
  reason,
});

const never = (table: string, column: string, reason: string): CasColumnClassification => ({
  table,
  column,
  holderClass: "never-ref",
  encoding: "none",
  reason,
});

export const CAS_HOLDER_CLASSIFICATION: readonly CasColumnClassification[] = Object.freeze([
  // 001: acceptance_refs
  never("acceptance_refs", "id", "INTEGER autoincrement primary key"),
  never("acceptance_refs", "shot_id", "FK to shots.id (shot identifier)"),
  never("acceptance_refs", "spec_id", "verifier specification identifier"),
  embedded("acceptance_refs", "params_json", "JSON verifier parameters may embed CAS refs"),

  // 008: approval
  never("approval", "approval_id", "cost approval primary key"),
  never("approval", "estimate_id", "FK to cost_estimate.estimate_id"),
  never("approval", "intent_id", "FK to paid_call_intent.intent_id"),
  never("approval", "project_id", "FK to projects.id"),
  never("approval", "logical_paid_operation_id", "logical paid operation identifier"),
  never("approval", "approved_max_micros", "INTEGER monetary ceiling"),
  never("approval", "currency", "ISO currency code"),
  never("approval", "approver_kind", "closed approver kind enum"),
  embedded("approval", "approver_ref", "free-text approver reference scanned conservatively"),
  never("approval", "channel", "approval channel name"),
  never("approval", "created_at", "ISO-8601 timestamp"),

  // 001 + 014: assets
  direct("assets", "id", "asset id equals content hash for CAS-ingested media (FP28)"),
  never("assets", "project_id", "FK to projects.id"),
  never("assets", "kind", "asset kind label"),
  embedded("assets", "uri", "asset URI may embed cas/sha256 reference"),
  embedded("assets", "meta_json", "JSON metadata may embed derived/source hashes"),
  never("assets", "source_type", "closed asset source type enum"),
  embedded("assets", "source_ref", "provenance source ref may name upstream CAS hash"),
  never("assets", "license", "license identifier string"),
  never("assets", "attribution", "human attribution text"),
  direct("assets", "schema_hash", "optional schema CAS content hash (migration 014)"),
  never("assets", "media_type", "MIME media type"),
  never("assets", "size_bytes", "INTEGER byte size"),
  never("assets", "created_at", "ISO-8601 timestamp"),

  // 008: call_attempt
  never("call_attempt", "call_attempt_id", "call attempt primary key"),
  never("call_attempt", "reservation_id", "FK to reservation.reservation_id"),
  never("call_attempt", "intent_id", "FK to paid_call_intent.intent_id"),
  never("call_attempt", "project_id", "FK to projects.id"),
  never("call_attempt", "logical_paid_operation_id", "logical paid operation identifier"),
  never("call_attempt", "provider_idempotency_key", "provider idempotency token"),
  never("call_attempt", "attempt_number", "INTEGER attempt counter"),
  never("call_attempt", "state", "closed attempt state enum"),
  never("call_attempt", "created_at", "ISO-8601 timestamp"),
  never("call_attempt", "state_updated_at", "ISO-8601 timestamp"),

  // 008: call_receipt
  never("call_receipt", "receipt_id", "call receipt primary key"),
  never("call_receipt", "call_attempt_id", "FK to call_attempt.call_attempt_id"),
  never("call_receipt", "project_id", "FK to projects.id"),
  never("call_receipt", "logical_paid_operation_id", "logical paid operation identifier"),
  never("call_receipt", "provider", "provider identifier"),
  never("call_receipt", "amount_micros", "INTEGER monetary amount"),
  never("call_receipt", "currency", "ISO currency code"),
  embedded("call_receipt", "receipt_reference", "provider/gateway receipt ref may name CAS object"),
  never("call_receipt", "received_at", "ISO-8601 timestamp"),

  // 001: capability_invocations
  never("capability_invocations", "id", "INTEGER autoincrement primary key"),
  never("capability_invocations", "shot_id", "FK to shots.id"),
  never("capability_invocations", "capability_id", "capability identifier"),
  never("capability_invocations", "version", "capability version string"),
  embedded(
    "capability_invocations",
    "params_json",
    "live capability params JSON (holds FP52 scene-ref markers and asset refs)",
  ),
  embedded("capability_invocations", "target", "optional target selector string"),
  embedded("capability_invocations", "time_json", "JSON time interval descriptor"),
  never("capability_invocations", "seed", "INTEGER deterministic seed"),
  never(
    "capability_invocations",
    "instance_id",
    "stable invocation-instance identity (migration 025)",
  ),
  never(
    "capability_invocations",
    "group_id",
    "stable library-application group identity (migration 025)",
  ),
  never(
    "capability_invocations",
    "seed_policy",
    "closed seed-policy enum (legacy-index | instance-id-v1, migration 025)",
  ),

  // 003: cas_assets
  registry("cas_assets", "content_hash", "CAS asset category registry hash"),
  never("cas_assets", "kind", "asset category kind"),
  never("cas_assets", "fs_relative_path", "derived relative path inside CAS root"),
  never("cas_assets", "registered_at", "ISO-8601 timestamp"),

  // 003: cas_capability_params
  registry("cas_capability_params", "content_hash", "CAS capability-params registry hash"),
  never("cas_capability_params", "capability_id", "capability identifier"),
  embedded(
    "cas_capability_params",
    "canonical_params_json",
    "canonical JSON params may embed Scene or asset hashes",
  ),
  never("cas_capability_params", "registered_at", "ISO-8601 timestamp"),

  // 007: cas_objects (catalog itself, not a holder)
  {
    table: "cas_objects",
    column: "content_hash",
    holderClass: "cas-catalog",
    encoding: "sha256-prefixed",
    reason: "CAS object catalog primary key (enumerated as universe, never self-retaining)",
  },
  never("cas_objects", "size_bytes", "INTEGER byte size"),
  never("cas_objects", "fs_relative_path", "canonical relative file path"),
  never("cas_objects", "created_at", "ISO-8601 creation timestamp used for grace-period check"),

  // 003: cas_renderer_documents
  registry(
    "cas_renderer_documents",
    "content_hash",
    "CAS renderer-document category registry hash",
  ),
  never("cas_renderer_documents", "renderer_id", "renderer identifier"),
  never("cas_renderer_documents", "document_kind", "document kind label"),
  never("cas_renderer_documents", "fs_relative_path", "derived relative path"),
  never("cas_renderer_documents", "registered_at", "ISO-8601 timestamp"),

  // 008: cost_estimate
  never("cost_estimate", "estimate_id", "cost estimate primary key"),
  never("cost_estimate", "intent_id", "FK to paid_call_intent.intent_id"),
  never("cost_estimate", "project_id", "FK to projects.id"),
  never("cost_estimate", "price_source_kind", "closed price source enum"),
  never("cost_estimate", "provider", "provider identifier"),
  never("cost_estimate", "model", "model identifier"),
  never("cost_estimate", "pricing_version_or_date", "pricing table version string"),
  never("cost_estimate", "unit_price_micros", "INTEGER unit price"),
  never("cost_estimate", "currency", "ISO currency code"),
  never("cost_estimate", "quantity", "INTEGER unit count"),
  never("cost_estimate", "estimated_amount_micros", "INTEGER estimated amount"),
  embedded("cost_estimate", "source_reference", "free-text pricing source reference"),
  never("cost_estimate", "created_at", "ISO-8601 timestamp"),

  // 008: cost_event
  never("cost_event", "event_id", "cost event primary key"),
  never("cost_event", "project_id", "FK to projects.id"),
  never("cost_event", "logical_paid_operation_id", "logical paid operation identifier"),
  never("cost_event", "revision_id", "revision identifier"),
  never("cost_event", "shot_id", "shot identifier"),
  never("cost_event", "provider", "provider identifier"),
  never("cost_event", "unit", "billing unit string"),
  never("cost_event", "quantity", "INTEGER quantity"),
  never("cost_event", "amount_micros", "INTEGER amount"),
  never("cost_event", "currency", "ISO currency code"),
  never("cost_event", "credential_alias", "credential alias name"),
  never("cost_event", "session_id", "session identifier"),
  embedded("cost_event", "acceptance_ref", "free-text acceptance ref"),
  embedded("cost_event", "repair_round_ref", "free-text repair round ref"),
  embedded("cost_event", "cache_event_ref", "free-text cache event ref"),
  embedded("cost_event", "escalation_ref", "free-text escalation ref"),
  never("cost_event", "occurred_at", "ISO-8601 timestamp"),

  // 008: cost_governance_event
  never("cost_governance_event", "governance_event_id", "governance event primary key"),
  never("cost_governance_event", "project_id", "FK to projects.id"),
  never("cost_governance_event", "kind", "closed governance event kind"),
  never("cost_governance_event", "call_attempt_id", "optional call attempt id"),
  never("cost_governance_event", "ledger_entry_id", "optional ledger entry id"),
  embedded("cost_governance_event", "note", "free-text operator/system note"),
  never("cost_governance_event", "recorded_at", "ISO-8601 timestamp"),

  // 001: escape_hatches
  never("escape_hatches", "shot_id", "FK to shots.id"),
  never("escape_hatches", "renderer_id", "renderer identifier"),
  direct("escape_hatches", "document_ref", "admitted escape-hatch renderer document CAS hash"),

  // 011: evidence_entries
  never("evidence_entries", "entry_id", "INTEGER primary key"),
  never("evidence_entries", "project_id", "FK to projects.id"),
  never("evidence_entries", "kind", "closed evidence kind enum"),
  direct("evidence_entries", "content_hash", "evidence artifact CAS hash"),
  never("evidence_entries", "size_bytes", "INTEGER byte size"),
  never("evidence_entries", "reference_eligible", "INTEGER boolean flag"),
  never("evidence_entries", "revision_id", "FK to project_revisions.revision_id"),
  never("evidence_entries", "shot_id", "optional shot identifier"),
  never("evidence_entries", "frame_index", "INTEGER frame index"),
  never("evidence_entries", "view", "view name"),
  direct("evidence_entries", "executed_document_ref", "executed renderer document CAS hash"),
  never("evidence_entries", "created_at", "ISO-8601 timestamp"),
  never("evidence_entries", "expires_at", "ISO-8601 expiration timestamp"),
  never("evidence_entries", "pinned", "INTEGER boolean flag"),

  // 011: evidence_frame_index
  never("evidence_frame_index", "project_id", "FK to projects.id"),
  never("evidence_frame_index", "revision_id", "FK to project_revisions.revision_id"),
  direct("evidence_frame_index", "render_ref", "render evidence CAS hash"),
  never("evidence_frame_index", "frame_index", "INTEGER frame index"),
  never("evidence_frame_index", "view", "view name"),
  direct("evidence_frame_index", "content_hash", "frame PNG CAS hash"),

  // 008: ledger_entry
  never("ledger_entry", "ledger_entry_id", "ledger entry primary key"),
  never("ledger_entry", "call_attempt_id", "FK to call_attempt.call_attempt_id"),
  never("ledger_entry", "receipt_id", "FK to call_receipt.receipt_id"),
  never("ledger_entry", "project_id", "FK to projects.id"),
  never("ledger_entry", "logical_paid_operation_id", "logical paid operation identifier"),
  never("ledger_entry", "provider", "provider identifier"),
  never("ledger_entry", "amount_micros", "INTEGER settled amount"),
  never("ledger_entry", "currency", "ISO currency code"),
  never("ledger_entry", "settled_at", "ISO-8601 timestamp"),

  // 010: legacy_renderer_migrations
  never("legacy_renderer_migrations", "migration_id", "INTEGER primary key"),
  never("legacy_renderer_migrations", "project_id", "FK to projects.id"),
  never("legacy_renderer_migrations", "shot_id", "FK to shots.id"),
  never("legacy_renderer_migrations", "from_renderer_id", "legacy renderer identifier"),
  never("legacy_renderer_migrations", "to_renderer_id", "target renderer identifier"),
  never("legacy_renderer_migrations", "document_kind", "document kind label"),
  direct("legacy_renderer_migrations", "document_ref", "migrated renderer document CAS hash"),
  embedded(
    "legacy_renderer_migrations",
    "backup_sha256",
    "possible bare 64-hex digest of legacy backup",
  ),
  never("legacy_renderer_migrations", "migrated_at", "ISO-8601 timestamp"),

  // 008: paid_call_intent
  never("paid_call_intent", "intent_id", "paid call intent primary key"),
  never("paid_call_intent", "project_id", "FK to projects.id"),
  never("paid_call_intent", "logical_paid_operation_id", "logical paid operation identifier"),
  embedded("paid_call_intent", "canonical_request_hash", "request digest (possible sha256/64-hex)"),
  never("paid_call_intent", "provider", "provider identifier"),
  never("paid_call_intent", "model", "model identifier"),
  never("paid_call_intent", "credential_alias", "credential alias"),
  never("paid_call_intent", "provider_idempotency_key", "provider idempotency token"),
  never("paid_call_intent", "created_at", "ISO-8601 timestamp"),

  // 008: project_budget
  never("project_budget", "project_id", "FK to projects.id"),
  never("project_budget", "currency", "ISO currency code"),
  never("project_budget", "amount_micros", "INTEGER budget amount"),
  never("project_budget", "updated_at", "ISO-8601 timestamp"),

  // 006: project_heads
  never("project_heads", "project_id", "FK to projects.id"),
  never("project_heads", "revision_id", "FK to project_revisions.revision_id"),
  never("project_heads", "updated_at", "ISO-8601 timestamp"),

  // 007: project_renderer_documents
  never("project_renderer_documents", "project_id", "FK to projects.id"),
  direct(
    "project_renderer_documents",
    "content_hash",
    "project-admitted renderer document CAS hash",
  ),
  never(
    "project_renderer_documents",
    "admission_id",
    "FK to renderer_document_admissions.admission_id",
  ),
  never("project_renderer_documents", "created_at", "ISO-8601 timestamp"),

  // 002 + 013 + 016: project_revisions
  never(
    "project_revisions",
    "revision_id",
    "snapshot revision hash identifier (not a cas_objects ref)",
  ),
  never("project_revisions", "project_id", "FK to projects.id"),
  never("project_revisions", "parent_revision_id", "parent revision identifier"),
  embedded(
    "project_revisions",
    "snapshot_json",
    "canonical project snapshot JSON (embeds FP52 markers, document refs, asset ids)",
  ),
  never("project_revisions", "created_at", "ISO-8601 timestamp"),
  direct(
    "project_revisions",
    "audio_document_ref",
    "optional AudioDocument CAS hash (migration 013)",
  ),
  direct(
    "project_revisions",
    "caption_track_ref",
    "optional CaptionTrack CAS hash (migration 016)",
  ),

  // 001: projects
  never("projects", "id", "project primary key"),
  never("projects", "schema_version", "project schema version string"),
  embedded("projects", "composition_json", "JSON composition settings"),
  never("projects", "seed", "INTEGER project seed"),

  // 004 + 011: provenance_edges
  never("provenance_edges", "id", "INTEGER primary key"),
  never("provenance_edges", "edge_kind", "closed provenance edge kind enum"),
  never("provenance_edges", "from_node_kind", "closed provenance node kind enum"),
  embedded(
    "provenance_edges",
    "from_node_id",
    "polymorphic provenance endpoint (may name CAS hash)",
  ),
  never("provenance_edges", "to_node_kind", "closed provenance node kind enum"),
  embedded("provenance_edges", "to_node_id", "polymorphic provenance endpoint (may name CAS hash)"),
  never("provenance_edges", "recorded_at", "ISO-8601 timestamp"),
  never("provenance_edges", "revision_id", "revision identifier"),
  never("provenance_edges", "renderer_version", "renderer version string"),
  never("provenance_edges", "toolchain_version", "toolchain version string"),

  // 001: renderer_bindings
  never("renderer_bindings", "shot_id", "FK to shots.id"),
  never("renderer_bindings", "renderer_id", "renderer identifier"),
  never("renderer_bindings", "document_kind", "renderer document kind"),
  direct("renderer_bindings", "document_ref", "bound renderer document CAS hash"),
  embedded("renderer_bindings", "deterministic_json", "JSON deterministic render config"),

  // 007: renderer_document_admissions
  never("renderer_document_admissions", "admission_id", "INTEGER primary key"),
  never("renderer_document_admissions", "project_id", "FK to projects.id"),
  never("renderer_document_admissions", "renderer_id", "renderer identifier"),
  never("renderer_document_admissions", "document_kind", "renderer document kind"),
  never("renderer_document_admissions", "document_version", "document version string"),
  direct("renderer_document_admissions", "content_hash", "admitted renderer document CAS hash"),
  never("renderer_document_admissions", "source", "trusted admission source token"),
  never("renderer_document_admissions", "admitted_at", "ISO-8601 timestamp"),

  // 008: reservation
  never("reservation", "reservation_id", "budget reservation primary key"),
  never("reservation", "approval_id", "FK to approval.approval_id"),
  never("reservation", "intent_id", "FK to paid_call_intent.intent_id"),
  never("reservation", "project_id", "FK to projects.id"),
  never("reservation", "amount_micros", "INTEGER reserved amount"),
  never("reservation", "currency", "ISO currency code"),
  never("reservation", "state", "closed reservation state enum"),
  never("reservation", "created_at", "ISO-8601 timestamp"),
  never("reservation", "closed_at", "ISO-8601 timestamp"),

  // 019: scene_ai_bases
  never("scene_ai_bases", "project_id", "FK to projects.id"),
  never("scene_ai_bases", "shot_id", "FK to shots.id"),
  never("scene_ai_bases", "revision_id", "FK to project_revisions.revision_id"),
  direct(
    "scene_ai_bases",
    "scene_ref",
    "last AI-written base MotionScene CAS hash for 3-way merge",
  ),
  never("scene_ai_bases", "updated_at", "ISO-8601 timestamp"),

  // 019: scene_edit_journal
  never("scene_edit_journal", "seq", "INTEGER autoincrement journal sequence"),
  never("scene_edit_journal", "project_id", "FK to projects.id"),
  never("scene_edit_journal", "shot_id", "FK to shots.id"),
  never("scene_edit_journal", "composition_id", "composition identifier within Scene"),
  never("scene_edit_journal", "op_id", "idempotent operation identifier"),
  never("scene_edit_journal", "actor", "closed actor enum ('human' | 'ai' | 'system')"),
  never("scene_edit_journal", "group_id", "gesture/batch group identifier"),
  never("scene_edit_journal", "base_revision_id", "FK to project_revisions.revision_id"),
  never("scene_edit_journal", "result_revision_id", "FK to project_revisions.revision_id"),
  embedded("scene_edit_journal", "recs_json", "serialized OpRec array JSON"),
  never("scene_edit_journal", "epochs_json", "JSON map of layerId -> integer epoch"),
  never("scene_edit_journal", "overridden_json", "JSON list of overridden field addresses"),
  never("scene_edit_journal", "undoes_op_id", "optional op_id of undone journal entry"),
  never("scene_edit_journal", "created_at", "ISO-8601 timestamp"),

  // 019: scene_op_receipts
  never("scene_op_receipts", "project_id", "FK to projects.id"),
  never("scene_op_receipts", "op_id", "idempotent operation identifier"),
  never(
    "scene_op_receipts",
    "payload_hash",
    "canonical request payload digest (not a CAS object ref)",
  ),
  embedded(
    "scene_op_receipts",
    "response_json",
    "cached idempotent response JSON (may contain sceneRef)",
  ),
  never("scene_op_receipts", "created_at", "ISO-8601 timestamp"),

  // 019: scene_shot_state
  never("scene_shot_state", "project_id", "FK to projects.id"),
  never("scene_shot_state", "shot_id", "FK to shots.id"),
  never("scene_shot_state", "epochs_json", "JSON map of layerId -> integer epoch"),
  never("scene_shot_state", "redo_stack_json", "JSON array of op_id strings"),
  never("scene_shot_state", "updated_at", "ISO-8601 timestamp"),

  // 001: schema_meta
  never("schema_meta", "version", "INTEGER migration version"),
  never("schema_meta", "applied_at", "ISO-8601 timestamp"),

  // 005: shot_acceptance_refs
  never("shot_acceptance_refs", "shot_id", "FK to shots.id"),
  never("shot_acceptance_refs", "acceptance_ref_id", "INTEGER FK to acceptance_refs.id"),
  never("shot_acceptance_refs", "position", "INTEGER list position"),

  // 012: shot_intent_manifests
  never("shot_intent_manifests", "manifest_id", "INTEGER primary key"),
  never("shot_intent_manifests", "project_id", "FK to projects.id"),
  never("shot_intent_manifests", "shot_id", "FK to shots.id"),
  never("shot_intent_manifests", "revision_id", "FK to project_revisions.revision_id"),
  embedded("shot_intent_manifests", "manifest_json", "JSON intent manifest"),
  never("shot_intent_manifests", "reviewer", "reviewer label"),
  never("shot_intent_manifests", "reason", "human-readable intent reason"),
  never("shot_intent_manifests", "created_at", "ISO-8601 timestamp"),

  // 017: shot_media_bindings
  never("shot_media_bindings", "id", "INTEGER autoincrement primary key"),
  never("shot_media_bindings", "project_id", "FK to projects.id"),
  never("shot_media_bindings", "shot_id", "FK to shots.id"),
  never("shot_media_bindings", "revision_id", "FK to project_revisions.revision_id"),
  direct("shot_media_bindings", "asset_ref", "bound media asset CAS hash"),
  never("shot_media_bindings", "start_frame", "INTEGER start frame"),
  never("shot_media_bindings", "duration_in_frames", "INTEGER duration in frames"),
  never("shot_media_bindings", "created_at", "ISO-8601 timestamp"),

  // 018: shot_scene_bindings
  never("shot_scene_bindings", "id", "INTEGER autoincrement primary key"),
  never("shot_scene_bindings", "project_id", "FK to projects.id"),
  never("shot_scene_bindings", "shot_id", "FK to shots.id"),
  never("shot_scene_bindings", "revision_id", "FK to project_revisions.revision_id"),
  direct("shot_scene_bindings", "scene_ref", "bound MotionScene v1 CAS hash (FP52)"),
  never("shot_scene_bindings", "scene_version", "MotionScene version string"),
  never("shot_scene_bindings", "scene_bytes", "INTEGER byte size"),
  never("shot_scene_bindings", "created_at", "ISO-8601 timestamp"),

  // 001 + 009 + 015: shots
  never("shots", "id", "shot primary key"),
  never("shots", "project_id", "FK to projects.id"),
  never("shots", "order_index", "INTEGER sequence order"),
  never("shots", "start_frame", "INTEGER start frame"),
  never("shots", "duration_frames", "INTEGER duration in frames"),
  embedded("shots", "parent_shot_rev", "declared parent lineage token (migration 009)"),
  embedded("shots", "transition_out_json", "JSON boundary transition spec (migration 015)"),
  embedded("shots", "style_binding_json", "applied template and immutable brand asset references"),
  direct(
    "shots",
    "library_binding_ref",
    "active canonical library binding document CAS hash (migration 025)",
  ),
  never("brand_kits", "project_id", "FK to projects.id"),
  never("brand_kits", "id", "project-scoped brand definition identifier"),
  embedded("brand_kits", "definition_json", "logo and font asset references"),

  // 022: persisted provider queue and media provenance
  never("generation_jobs", "project_id", "generation job metadata"),
  never("generation_jobs", "job_id", "generation job metadata"),
  never("generation_jobs", "kind", "generation job metadata"),
  never("generation_jobs", "model", "generation job metadata"),
  direct("generation_jobs", "payload_ref", "CAS content address"),
  embedded("generation_jobs", "price_json", "operator price-source snapshot"),
  never("generation_jobs", "estimate_id", "generation job metadata"),
  never("generation_jobs", "license", "generation job metadata"),
  never("generation_jobs", "attribution", "generation job metadata"),
  never("generation_jobs", "state", "generation job metadata"),
  never("generation_jobs", "submitted_at", "submit claim timestamp"),
  never("generation_jobs", "recovered", "generation job metadata"),
  never("generation_jobs", "remote_id", "generation job metadata"),
  direct("generation_jobs", "receipt_ref", "CAS content address"),
  direct("generation_jobs", "gateway_provenance_ref", "CAS content address"),
  direct("generation_jobs", "result_ref", "CAS content address"),
  direct("generation_jobs", "asset_ref", "CAS content address"),
  never("generation_jobs", "error", "generation job metadata"),
  never(
    "generation_jobs",
    "production_run_id",
    "FK to production_runs.run_id for a standalone media_generation run (migration 026)",
  ),
  never("generation_jobs", "attempt_id", "FK to the producing production attempt (migration 026)"),

  // 022: production_runs, production_attempts, production_events, production_retention_refs
  never("production_runs", "run_id", "production run primary key"),
  never("production_runs", "project_id", "FK to projects.id"),
  never("production_runs", "operation", "closed production operation enum"),
  never("production_runs", "caller_scope", "caller scope identifier"),
  never("production_runs", "request_token", "optional caller idempotency token"),
  never(
    "production_runs",
    "request_fingerprint",
    "canonical request fingerprint (not a CAS object)",
  ),
  never("production_runs", "base_revision_id", "FK/reference to starting project revision"),
  never("production_runs", "execution_status", "closed execution status axis"),
  never("production_runs", "archive_status", "closed archive status axis"),
  never("production_runs", "reuse_status", "closed reuse status axis"),
  direct("production_runs", "requested_snapshot_ref", "frozen requested snapshot CAS hash"),
  direct("production_runs", "resolved_snapshot_ref", "frozen resolved snapshot CAS hash"),
  direct("production_runs", "result_manifest_ref", "frozen result manifest CAS hash"),
  direct("production_runs", "receipt_ref", "full persisted run receipt CAS hash"),
  direct("production_runs", "archive_manifest_ref", "durable archive manifest CAS hash"),
  direct("production_runs", "executed_ref", "executed-stage identity/CAS hash (migration 026)"),
  direct(
    "production_runs",
    "retention_manifest_ref",
    "full required-object closure retention manifest CAS hash (migration 026)",
  ),
  never(
    "production_runs",
    "active_attempt_id",
    "currently active attempt id for worker fencing (migration 026)",
  ),
  never(
    "production_runs",
    "worker_lease_id",
    "worker lease token guarding the active attempt (migration 026)",
  ),
  never("production_runs", "failure_reason", "human failure explanation"),
  never("production_runs", "created_at", "ISO-8601 timestamp"),
  never("production_runs", "updated_at", "ISO-8601 timestamp"),

  never("production_attempts", "attempt_id", "production attempt primary key"),
  never("production_attempts", "run_id", "FK to production_runs.run_id"),
  never("production_attempts", "attempt_number", "INTEGER attempt sequence number"),
  never("production_attempts", "stage", "current/last execution stage"),
  direct("production_attempts", "resolved_snapshot_ref", "per-attempt resolved snapshot CAS hash"),
  embedded(
    "production_attempts",
    "executed_identity_json",
    "executed document/toolchain identity JSON",
  ),
  direct("production_attempts", "result_manifest_ref", "per-attempt result manifest CAS hash"),
  direct("production_attempts", "requested_ref", "per-attempt requested-stage CAS hash (026)"),
  direct("production_attempts", "resolved_ref", "per-attempt frozen resolved-plan CAS hash (026)"),
  direct("production_attempts", "executed_ref", "per-attempt executed-stage CAS hash (026)"),
  direct("production_attempts", "result_ref", "per-attempt result-stage CAS hash (026)"),
  direct(
    "production_attempts",
    "retention_manifest_ref",
    "per-attempt full-closure retention manifest CAS hash (026)",
  ),
  never(
    "production_attempts",
    "worker_lease_id",
    "worker lease token that owns this attempt (migration 026)",
  ),
  never(
    "production_attempts",
    "request_fingerprint",
    "canonical request fingerprint (not a CAS object, migration 026)",
  ),
  never("production_attempts", "status", "closed attempt status"),
  never("production_attempts", "error_message", "attempt failure diagnostic"),
  never("production_attempts", "created_at", "ISO-8601 timestamp"),
  never("production_attempts", "updated_at", "ISO-8601 timestamp"),

  never("production_events", "event_id", "INTEGER autoincrement primary key"),
  never("production_events", "run_id", "FK to production_runs.run_id"),
  never("production_events", "attempt_id", "optional FK to production_attempts.attempt_id"),
  never("production_events", "event_kind", "production lifecycle event kind"),
  embedded("production_events", "detail_json", "event detail JSON scanned conservatively"),
  never("production_events", "created_at", "ISO-8601 timestamp"),

  never("production_retention_refs", "id", "INTEGER autoincrement primary key"),
  never("production_retention_refs", "run_id", "FK to production_runs.run_id"),
  never("production_retention_refs", "project_id", "FK to projects.id"),
  direct("production_retention_refs", "object_ref", "explicit retained CAS object closure root"),
  never("production_retention_refs", "role", "retention role enum"),
  never("production_retention_refs", "retention_class", "required_original vs rebuildable_cache"),
  never("production_retention_refs", "created_at", "ISO-8601 timestamp"),

  // 024: library install/activation facts (S3). The immutable package payload is
  // on disk; these rows hold the pin identity and the publisher/local proofs. Any
  // evidence refs inside the proof JSON are conservatively retained.
  embedded(
    "library_installations",
    "pin_key",
    "id@version@sha256 digest key; scanned for the embedded payload digest",
  ),
  never("library_installations", "scope_key", "activation scope key (global/workspace/project)"),
  never("library_installations", "id", "library item logical id"),
  never("library_installations", "version", "library item version string"),
  direct("library_installations", "digest", "immutable payload digest of the installed pin"),
  never("library_installations", "kind", "closed library kind label"),
  embedded("library_installations", "scope_json", "declared/activation scope JSON"),
  never("library_installations", "status", "closed install lifecycle status"),
  never(
    "library_installations",
    "verification_status",
    "closed proof verification status (verified/legacy-boolean/...)",
  ),
  never("library_installations", "host_build", "host adapter build identifier"),
  embedded("library_installations", "failure_reason", "human-readable activation failure reason"),
  never("library_installations", "installed_at", "ISO-8601 timestamp"),
  never("library_installations", "updated_at", "ISO-8601 timestamp"),
  embedded("library_installations", "source_url", "publisher source URL"),
  embedded(
    "library_installations",
    "publisher_proof_json",
    "publisher proof JSON (evidenceRefs are CAS handles)",
  ),
  embedded(
    "library_installations",
    "local_proof_json",
    "local proof verdict JSON (evidenceRefs are CAS handles)",
  ),

  // SQLite internal autoincrement table
  never("sqlite_sequence", "name", "SQLite internal table name"),
  never("sqlite_sequence", "seq", "SQLite internal sequence integer"),

  // 025: durable library-application idempotency records. The result JSON may
  // embed a resolved binding ref, so it is token-scanned conservatively; the
  // active binding itself is held by `shots.library_binding_ref`.
  never("library_applications", "id", "INTEGER autoincrement primary key"),
  never("library_applications", "project_id", "FK to projects.id"),
  embedded(
    "library_applications",
    "application_token",
    "host-supplied idempotency token scanned conservatively for hash-like values",
  ),
  embedded(
    "library_applications",
    "request_fingerprint",
    "canonical request fingerprint digest (not a CAS object reference)",
  ),
  never("library_applications", "shot_id", "FK to shots.id"),
  never("library_applications", "group_id", "applied library group identity"),
  never("library_applications", "revision_id", "created project revision identifier"),
  embedded(
    "library_applications",
    "result_json",
    "cached idempotent application result JSON (may embed a binding ref)",
  ),
  never("library_applications", "created_at", "ISO-8601 timestamp"),

  // 027: the persistent extraction outbox. Task identity is candidate-independent;
  // the checkpoint holds the full deterministic candidate payload (which may embed
  // dependency/asset CAS refs), and `proof_ref` addresses the extraction proof.
  never("library_extraction_outbox", "task_id", "stable extraction task identity"),
  never("library_extraction_outbox", "run_id", "FK to production_runs.run_id"),
  never("library_extraction_outbox", "attempt_id", "FK to production_attempts.attempt_id"),
  never("library_extraction_outbox", "project_id", "FK to projects.id"),
  never("library_extraction_outbox", "extractor_build", "closed extractor build identity"),
  never("library_extraction_outbox", "policy_version", "closed extraction policy version"),
  never("library_extraction_outbox", "status", "closed extraction task status enum"),
  embedded(
    "library_extraction_outbox",
    "checkpoint_json",
    "crash-safe candidate checkpoint (payload, version, evidence refs)",
  ),
  embedded(
    "library_extraction_outbox",
    "candidate_pin_json",
    "allocated candidate pin JSON (embeds the payload digest)",
  ),
  embedded(
    "library_extraction_outbox",
    "candidate_digest",
    "candidate payload digest (output dedupe, not a CAS object ref)",
  ),
  direct("library_extraction_outbox", "proof_ref", "extraction proof CAS object hash"),
  embedded("library_extraction_outbox", "error", "free-text failure diagnostic"),
  never("library_extraction_outbox", "created_at", "ISO-8601 timestamp"),
  never("library_extraction_outbox", "updated_at", "ISO-8601 timestamp"),
]);
