// FP35-toolhost-component-registry — public `@motion/core/toolhost` entry.
//
// Deliberately NOT re-exported on the `@motion/core` root surface: ToolHost entries
// are INTERNAL only and are never model-exposed in v1 (ACR-FACTORY-FP35-001
// approval scope), so the 9-tool surface stays unchanged (AI-04). Consumers import
// this subpath directly, like `@motion/core/scene-source`.
export {
  TOOL_HOST_EFFECT_CLASSES,
  TOOL_HOST_ENTRY_KINDS,
  TOOL_HOST_ERROR_CODES,
  TOOL_HOST_FLAT_TOKEN,
  TOOL_HOST_INPUT_FIELD_TYPES,
  TOOL_HOST_SELECTION_DIAGNOSTIC_CODES,
  ToolHostError,
} from "./contract.js";
export type {
  ToolHostCaps,
  ToolHostEffectClass,
  ToolHostEntry,
  ToolHostEntryDefinition,
  ToolHostEntryKind,
  ToolHostErrorCode,
  ToolHostInputField,
  ToolHostInputFieldType,
  ToolHostInputSchema,
  ToolHostSelectionDiagnostic,
  ToolHostSelectionDiagnosticCode,
  ToolHostSelectionRecord,
  ToolHostSelectionResult,
  ToolHostSelectionSignals,
} from "./contract.js";

export { createToolHostRegistry, defineToolHostEntry, isToolHostEntry } from "./registry.js";
export type { ToolHostRegistry } from "./registry.js";

export {
  COMPOSITION_LITERAL_COMPONENT_MAP,
  TOOL_HOST_RULE_VERSION,
  TOOL_HOST_SELECTION_RULES,
  assertCompositionLiteralMapWellFormed,
  selectEntry,
} from "./selection.js";
export type { ToolHostSelectionOptions, ToolHostSelectionPersistence } from "./selection.js";

export {
  assertToolHostEntryExecutable,
  readToolHostSelection,
  recordToolHostSelectionProvenance,
  toToolHostSelectionEdgeInput,
  toolHostSelectionRecordJson,
  writeToolHostSelectionToCas,
} from "./provenance.js";
export type { ToolHostProvenanceEndpoints, ToolHostSelectionProvenance } from "./provenance.js";
export type { CallContext } from "./provenance.js";
