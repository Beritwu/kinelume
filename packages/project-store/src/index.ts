// @motion/project-store — SQLite(WAL) project-state persistence.
//
// N02-02 freezes the physical schema, connection policy and forward migrator
// (node document §9). Downstream N02 nodes add their own tables via new
// migrations; they must not edit `001-initial`.
export {
  MIN_SQLITE_VERSION,
  ForeignKeysError,
  JournalModeError,
  SqliteVersionError,
  UnsafeDatabasePathError,
  assertSqliteVersion,
  compareSqliteVersions,
  openProjectStore,
} from "./connection.js";
export type { OpenProjectStoreOptions, ProjectStoreConnection } from "./connection.js";
export { LATEST_SCHEMA_VERSION, MIGRATIONS, runMigrations } from "./migrations/index.js";
export type { Migration, MigrationResult } from "./migrations/index.js";
export { canonicalizeProjectSnapshot, computeSnapshotHash } from "./canonical-serialize.js";
export type { ProjectSnapshot } from "./canonical-serialize.js";
export {
  computeRevisionId,
  getLatestRevision,
  getRevision,
  insertRevision,
  listRevisionHistory,
} from "./revisions.js";
export type { InsertRevisionInput, RevisionRecord } from "./revisions.js";
// ACR-001 N02-EXT-01 — mutable per-project head pointer (migration 006).
export { getProjectHead, upsertProjectHead } from "./project-heads.js";
export type { ProjectHeadRecord, UpsertProjectHeadInput } from "./project-heads.js";
// N02-04 — CAS-lite content addressing (node §9).
export {
  CAS_CATEGORIES,
  CAS_HASH_PATTERN,
  CasByteStoreError,
  MAX_CAS_OBJECT_BYTES,
  assertCasHash,
  canonicalizeCapabilityParams,
  canonicalizeDerivedCacheKey,
  computeCanonicalCasPath,
  computeCapabilityParamsHash,
  computeCasPath,
  computeContentHash,
  computeDerivedCacheKey,
  computeProjectRevisionRef,
  createCasByteStore,
  isCasHash,
  sha256Prefixed,
} from "./cas/index.js";
export type {
  CasByteStore,
  CasByteStoreErrorCode,
  CasCategory,
  CasObjectRecord,
  DerivedCacheKeyInput,
  DerivedRenderedInputs,
} from "./cas/index.js";
// FP02-document-cas-resolver-registry (ACR-FACTORY-FP02-001): the project-scoped
// renderer-document admission/membership and the single resolver registry.
export {
  MAX_RENDERER_DOCUMENT_BYTES,
  RendererDocumentError,
  assertEscapeHatchDocumentAdmitted,
  assertRendererDocumentAdmitted,
  assertTrustedDocumentSource,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
} from "./renderer-documents/index.js";
export type {
  AssertEscapeHatchDocumentAdmittedInput,
  AssertRendererDocumentAdmittedInput,
  PutRendererDocumentInput,
  RendererDocumentAdmission,
  RendererDocumentErrorCode,
  RendererDocumentKindRegistration,
  RendererDocumentRegistry,
  RendererDocumentStore,
  RendererDocumentStoreOptions,
  RendererDocumentValidationContext,
  RendererDocumentValidator,
  ResolveRendererDocumentRequest,
  ResolvedRendererDocument,
} from "./renderer-documents/index.js";
// N09-09 closure — I-10 asset admission (header/MIME) + I-11 derived-cache lifecycle.
export {
  AssetAdmissionError,
  DEFAULT_DERIVED_CACHE_TTL_MS,
  MAX_ASSET_BYTES,
  assertAssetAdmissible,
  isDerivedCacheEntryExpired,
  isWellFormedContentHash,
  selectExpiredDerivedCacheEntries,
  selectLiveDerivedCacheEntries,
  sniffMediaType,
} from "./cas/index.js";
export type {
  AssetAdmissionErrorCode,
  AssetAdmissionInput,
  DerivedCacheEntry,
} from "./cas/index.js";
// FP14-frame-materialization-resolver (ACR-FACTORY-FP14-001): the evidence CAS
// class, the read-time resolver (errors: missing | tampered | expired |
// ineligible), the evidence provenance node/edges, the rebuildable frame index
// and the TTL/GC policy (migration 011).
export {
  DEFAULT_EVIDENCE_TTL_MS,
  EVIDENCE_KINDS,
  EvidenceResolveError,
  EvidenceStoreError,
  MAX_EVIDENCE_BYTES,
  assertEvidenceBinding,
  bindingView,
  countFrameIndexRows,
  createEvidenceStore,
  gcEvidence,
  getEvidenceProvenance,
  isEvidenceEntryExpired,
  isEvidenceKind,
  listEvidenceEntries,
  lookupFrameEvidence,
  readEvidenceEntry,
  rebuildFrameIndex,
  recordEvidenceProvenance,
  selectExpiredEvidenceEntries,
} from "./evidence/index.js";
export type {
  EvidenceBinding,
  EvidenceKind,
  EvidenceProvenanceInput,
  EvidenceRecord,
  EvidenceResolveErrorCode,
  EvidenceResolveErrorContext,
  EvidenceResolvePurpose,
  EvidenceStore,
  EvidenceStoreErrorCode,
  EvidenceStoreOptions,
  ExpiredEvidenceEntry,
  FrameIndexKey,
  PutEvidenceInput,
  RetainEvidenceInput,
  RetainedEvidenceRecord,
  ResolveEvidenceRequest,
  ResolvedEvidence,
} from "./evidence/index.js";
// N02-05 — provenance-edge recording (node §9).
export {
  PROVENANCE_EDGE_KINDS,
  PROVENANCE_NODE_KINDS,
  ProvenanceEdgeValidationError,
  getEdgeById,
  getEdgesFrom,
  getEdgesTo,
  getExecutedDocumentEdges,
  getShotBindingEdges,
  isKnownAssetReference,
  recordEdge,
  traceLineage,
} from "./provenance.js";
export type {
  LineageDirection,
  ProvenanceEdge,
  ProvenanceEdgeInput,
  ProvenanceEdgeKind,
  ProvenanceNodeKind,
} from "./provenance.js";
// FP09-single-remotion-host (ACR-FACTORY-C-HOST-001 §6 item 3): the read-only
// legacy renderer identity, its binding write gate, and the explicit legacy
// Canvas binding migration with a verified backup (migration 010).
export {
  LEGACY_RENDERER_IDS,
  LEGACY_RENDERER_WRITE_REJECTED,
  LegacyRendererWriteError,
  assertRendererBindingWritable,
  isLegacyRendererId,
} from "./legacy-renderer.js";
export type { LegacyRendererId } from "./legacy-renderer.js";
export {
  HOST_RENDERER_ID,
  LegacyCanvasMigrationError,
  migrateLegacyCanvasBindings,
  restoreLegacyCanvasBackup,
} from "./legacy-migration.js";
export type {
  LegacyCanvasConversion,
  LegacyCanvasMigrationErrorCode,
  LegacyCanvasMigrationReport,
  LegacyCanvasMigrationTarget,
  MigrateLegacyCanvasBindingsOptions,
} from "./legacy-migration.js";

// FP12-measurement-producers (ACR-FACTORY-FP12-001 §6 item 2): the per-Shot-
// revision intent-manifest store (migration 012).
export {
  getShotIntentManifest,
  listShotIntentManifests,
  putShotIntentManifest,
} from "./intent-manifests.js";
export type {
  PutShotIntentManifestInput,
  ShotIntentManifestKey,
  ShotIntentManifestRecord,
} from "./intent-manifests.js";

// FP23-audio-document-model (ACR-FACTORY-FP23-001): the AudioDocument model
// (JSON-Schema-backed runtime validation, AI-05), its CAS store and its
// per-revision reference (migration 013).
export {
  AUDIO_DOCUMENT_SCHEMA_VERSION,
  AUDIO_TRACK_KINDS,
  AudioDocumentError,
  MAX_AUDIO_DOCUMENT_BYTES,
  assertAudioDocument,
  canonicalizeAudioDocument,
  getAudioDocument,
  getAudioDocumentRef,
  isAudioDocument,
  putAudioDocument,
  putEditedWave,
} from "./audio/index.js";
export type {
  AudioClip,
  AudioDocument,
  AudioDocumentAdmission,
  AudioDocumentErrorCode,
  AudioFade,
  AudioTrack,
  AudioTrackKind,
  GetAudioDocumentRequest,
  PutAudioDocumentInput,
  PutAudioDocumentOptions,
  ResolvedAudioDocument,
} from "./audio/index.js";

// FP28-asset-schema-media-cas (ACR-FACTORY-FP28-001): the extended Asset kind
// taxonomy/schema, validated local media ingest through the shared CAS byte
// writer, the verified-copy materializer and the I-3/I-10/I-4 policy helpers
// (migration 014).
export {
  ASSET_KINDS,
  DEFAULT_DECODE_BOMB_LIMITS,
  DEFAULT_MAX_INGEST_WALL_CLOCK_MS,
  MAX_INGEST_BYTES,
  MEDIA_FAMILIES,
  MediaAssetError,
  SENSITIVE_DIRECTORY_NAMES,
  assertAssetDescriptor,
  assertDecodeBombLimits,
  detectMedia,
  familyFromMime,
  ingestAsset,
  ingestGeneratedAsset,
  isAssetKind,
  isKindCompatibleWithFamily,
  materializeAsset,
  readAsset,
  readImageDimensions,
  resolveMediaSource,
  updateAssetDeclaration,
} from "./media/index.js";
export type {
  AssetDescriptor,
  AssetKind,
  AssetSource,
  DecodeBombLimits,
  DetectedMedia,
  ImageDimensions,
  IngestAssetInput,
  IngestAssetOptions,
  IngestedAsset,
  UpdateAssetDeclarationInput,
  MaterializeAssetOptions,
  MaterializeAssetRequest,
  MaterializedAsset,
  MediaAssetErrorCode,
  MediaFamily,
  ResolvedMediaSource,
  SourcePathPolicyOptions,
} from "./media/index.js";

// FP29-derivative-license-binding (ACR-FACTORY-FP29-001 §6 item 5): the
// append-only Shot↔media binding (frame-domain reference interval) and its
// project-scoped, fail-closed writer (migration 017).
export {
  MediaBindingError,
  bindShotMedia,
  listShotMediaBindings,
  resolveEffectiveShotMediaBindings,
} from "./media/index.js";
export type {
  BindShotMediaRequest,
  MediaBindingErrorCode,
  MediaInterval,
  ShotMediaBinding,
} from "./media/index.js";

// FP25-caption-track (ACR-FACTORY-FP25-001): the CaptionTrack boundary document
// (JSON-Schema-backed runtime validation, AI-05), the SRT/WebVTT sidecar
// serializer/parser, its CAS store and its per-revision reference (migration 016).
export {
  CAPTION_SIDECAR_ASSET_KIND,
  CAPTION_SIDECAR_FORMATS,
  CAPTION_TRACK_ASSET_KIND,
  CAPTION_TRACK_SCHEMA_VERSION,
  CaptionTrackError,
  MAX_CAPTION_SIDECAR_BYTES,
  MAX_CAPTION_TRACK_BYTES,
  assertCaptionTextSafe,
  assertCaptionTrack,
  assertCaptionTrackWithinDuration,
  canonicalizeCaptionTrack,
  escapeCaptionText,
  formatSidecarTimestamp,
  frameToMilliseconds,
  getCaptionTrack,
  getCaptionTrackRef,
  isCaptionTrack,
  parseCaptionSidecar,
  putCaptionSidecar,
  putCaptionTrack,
  serializeCaptionSidecar,
} from "./caption/index.js";
export type {
  AssertCaptionTrackOptions,
  CaptionCue,
  CaptionSidecarAdmission,
  CaptionSidecarFormat,
  CaptionTrack,
  CaptionTrackAdmission,
  CaptionTrackErrorCode,
  CaptionWord,
  GetCaptionTrackRequest,
  ParsedSidecar,
  ParsedSidecarCue,
  PutCaptionSidecarInput,
  PutCaptionTrackInput,
  PutCaptionTrackOptions,
  ResolvedCaptionTrack,
  SerializeCaptionSidecarOptions,
} from "./caption/index.js";

// FP52 + ACR-SCENE-STUDIO-001: Shot↔Scene bindings (migration 018) and durable
// Scene Studio edit journal, AI landing bases, shot state & opId receipts (migration 019).
export {
  appendSceneJournalEntry,
  bindShotScene,
  copySceneBindingsToRevision,
  insertSceneOpReceipt,
  listSceneJournalEntries,
  readSceneAiBase,
  readSceneOpReceipt,
  readSceneShotState,
  readShotSceneBindings,
  upsertSceneAiBase,
  upsertSceneShotState,
} from "./scene/index.js";
export type {
  AppendSceneJournalRequest,
  BindShotSceneRequest,
  SceneAiBaseRecord,
  SceneBindingPair,
  SceneEditJournalRecord,
  SceneOpReceiptRecord,
  SceneShotStateRecord,
  ShotSceneBinding,
} from "./scene/index.js";

// FP53-cas-reachability-gc (ACR-SCENE-STUDIO-001 §2.3): Conservative CAS
// reachability query, read-only dry-run report, and host-only orphan Scene GC.
export {
  CAS_HOLDER_CLASSIFICATION,
  CasGcError,
  DEFAULT_CAS_GC_GRACE_MS,
  collectUnreachableCas,
  computeCasReachability,
  isCanonicalMotionSceneBytes,
  runCasDryRun,
} from "./cas/index.js";
export type {
  CasCollectReport,
  CasColumnClassification,
  CasGcErrorCode,
  CasHolderClass,
  CasObjectDisposition,
  CasObjectDispositionKind,
  CasReachabilityReport,
  CasRefEncoding,
  CollectUnreachableCasOptions,
  ComputeCasReachabilityOptions,
  HostCasDryRunOptions,
  UnclassifiedColumn,
} from "./cas/index.js";
export { brandKitId, listBrandKits, registerBrandKit } from "./media/brand-kits.js";
export { listBrandAssets } from "./media/store.js";
export type { BrandKitDefinition, ShotStyleBinding, StoredBrandKit } from "./media/brand-kits.js";

// M2 (VM-REQ-PRODUCTION-ASSETS-001 P1/P2): persistent production runs, attempts,
// events, and explicit CAS retention closure (migration 022).
export { ProductionStoreError, createProductionStore } from "./production/index.js";
export {
  EXTRACTION_EXTRACTOR_BUILD,
  EXTRACTION_POLICY_VERSION,
  EXTRACTION_RESUMABLE_STATUSES,
  EXTRACTION_TASK_STATUSES,
  computeExtractionTaskId,
  createExtractionOutboxStore,
  enqueueExtractionTask,
} from "./production/index.js";
export type {
  EnqueueExtractionTaskInput,
  ExtractionOutboxStore,
  ExtractionOutboxTask,
  ExtractionTaskIdentity,
  ExtractionTaskStatus,
  ListExtractionTasksOptions,
  UpdateExtractionTaskInput,
} from "./production/index.js";
export type {
  ArchiveProductionRunInput,
  BeginProductionRunInput,
  BeginProductionRunResult,
  CompleteProductionRunInput,
  ProductionArchiveStatus,
  ProductionAttemptRecord,
  ProductionExecutionStatus,
  ProductionOperation,
  ProductionRetentionEntry,
  ProductionReuseStatus,
  ProductionRunRecord,
  ProductionStage,
  ProductionStore,
  ProductionStoreErrorCode,
  RecordExecutedStageInput,
  RecordResolvedStageInput,
  RecordResultStageInput,
  RetentionClass,
  RetentionRole,
} from "./production/index.js";
