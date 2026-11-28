// FP08-capability-measurable-semantics — cross-layer enum/parameter consistency
// (ACR-FACTORY-FP08-001 §6 item 2, MF002-10).
//
// Before FP08 a schema-valid `camera_move` call could name a member the registry
// never had (`track`) or a parameter it did not know (`amount`), and the failure
// surfaced DEEP in the adapter instead of at the tool boundary. This module is
// the single explicit mapping table between the model-visible tool surface and
// the capability registry, and the checker that enforces equality IN BOTH
// DIRECTIONS: every tool-side enum/parameter has a registry target and every
// registry-resolvable member has a tool-side source. An unmapped member on either
// side is a mismatch (fail-closed).
//
// Placement: it must import BOTH the authoritative `listTools()` (apps/mcp-server
// owns it) and the registry (`@motion/capability-runtime/primitives`), so it lives
// in the app that already depends on both. It is test/consistency data and adds
// no model-visible tool, no runtime handler and no new surface.
//
// The mapping records where each tool-side input lands: either a registry
// primitive parameter, or the frozen IR invocation `time.easing` binding (which
// is part of `CapabilityInvocation.time`, not a primitive parameter).

import { getPrimitive } from "@motion/capability-runtime/primitives";
import type { PrimitiveParameter } from "@motion/capability-runtime/primitives";
import {
  CAPABILITY_ASSERTION_TEMPLATES,
  assertionTemplateFor,
} from "@motion/capability-runtime/primitives";

import { getTool, listTools } from "./registry.js";
import type { ToolDescriptor } from "./contract.js";

/** Where a tool-side parameter lands in the capability layer. */
export type ParamTarget =
  | { readonly kind: "primitive-param"; readonly name: string }
  | { readonly kind: "invocation-time"; readonly field: "easing" };

/** One tool-side parameter and its registry/IR target. */
export interface FamilyParamMapping {
  readonly toolParam: string;
  readonly target: ParamTarget;
}

/** The explicit mapping of one capability family onto its tool. */
export interface FamilyToolBinding {
  readonly capabilityId: string;
  readonly toolName: string;
  /** The tool enum parameter and the registry parameter it must equal. */
  readonly enumParam: { readonly toolParam: string; readonly registryParam: string };
  /** Every tool-side parameter and its target. */
  readonly params: readonly FamilyParamMapping[];
}

/**
 * The explicit mapping table for the two families FP07 wired and FP08 measured.
 *
 * `track` is deliberately absent: it was removed from the tool surface by
 * ACR-FACTORY-FP08-001 (through the FP01 procedure) because the registry never
 * had it. `amount` maps to the registry `camera.move.amount` parameter added by
 * the FP08 parameter-domain extension.
 */
export const CAPABILITY_TOOL_BINDINGS: readonly FamilyToolBinding[] = Object.freeze([
  Object.freeze({
    capabilityId: "camera.move",
    toolName: "camera_move",
    enumParam: { toolParam: "direction", registryParam: "direction" },
    params: Object.freeze([
      Object.freeze({ toolParam: "direction", target: Object.freeze({ kind: "primitive-param" as const, name: "direction" }) }),
      Object.freeze({ toolParam: "durationFrames", target: Object.freeze({ kind: "primitive-param" as const, name: "durationInFrames" }) }),
      Object.freeze({ toolParam: "amount", target: Object.freeze({ kind: "primitive-param" as const, name: "amount" }) }),
      Object.freeze({ toolParam: "easing", target: Object.freeze({ kind: "invocation-time" as const, field: "easing" }) }),
    ]),
  }),
  Object.freeze({
    capabilityId: "transition",
    toolName: "transition",
    enumParam: { toolParam: "kind", registryParam: "style" },
    params: Object.freeze([
      Object.freeze({ toolParam: "kind", target: Object.freeze({ kind: "primitive-param" as const, name: "style" }) }),
      Object.freeze({ toolParam: "durationFrames", target: Object.freeze({ kind: "primitive-param" as const, name: "durationInFrames" }) }),
      Object.freeze({ toolParam: "easing", target: Object.freeze({ kind: "invocation-time" as const, field: "easing" }) }),
    ]),
  }),
]);

function toolProperties(schema: Record<string, unknown>): Record<string, unknown> {
  const properties = schema["properties"];
  return typeof properties === "object" && properties !== null
    ? (properties as Record<string, unknown>)
    : {};
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return undefined;
    out.push(item);
  }
  return out;
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.every((value, index) => value === sortedRight[index]);
}

/** Check one family binding; returns mismatch strings (empty = consistent). */
export function checkFamilyBindingConsistency(
  binding: FamilyToolBinding,
  defs: readonly ToolDescriptor[],
): string[] {
  const mismatches: string[] = [];
  const tool = defs.find((candidate) => candidate.name === binding.toolName);
  if (tool === undefined) {
    return [`tool ${binding.toolName} is not on the frozen surface`];
  }
  const definition = getPrimitive(binding.capabilityId);
  if (definition === undefined) {
    return [`capability ${binding.capabilityId} is not registered`];
  }
  const registryParams = new Map(definition.parameters.map((p) => [p.name, p]));
  const properties = toolProperties(tool.inputSchema);
  const toolParamNames = Object.keys(properties);

  // 1. Enum equality in both directions (mapped enum param).
  const registryEnumParam = binding.enumParam.registryParam;
  const registryEnumParamDef = registryParams.get(registryEnumParam);
  if (registryEnumParamDef === undefined) {
    mismatches.push(
      `${binding.capabilityId}: registry enum parameter ${registryEnumParam} is not registered`,
    );
  } else {
    const toolEnum = asStringArray(
      (properties[binding.enumParam.toolParam] as Record<string, unknown> | undefined)?.["enum"],
    );
    if (toolEnum === undefined) {
      mismatches.push(
        `${binding.toolName}.${binding.enumParam.toolParam}: no enum to compare with ${binding.capabilityId}.${registryEnumParam}`,
      );
    } else if (!sameStringSet(toolEnum, registryEnumParamDef.enumValues ?? [])) {
      mismatches.push(
        `${binding.toolName}.${binding.enumParam.toolParam} enum [${toolEnum.join(",")}] != registry ` +
          `${binding.capabilityId}.${registryEnumParam} enum [${(registryEnumParamDef.enumValues ?? []).join(",")}]`,
      );
    }
  }

  // 2. Every tool parameter has a mapping (no unmapped tool-side member).
  const mappedToolParams = new Set(binding.params.map((p) => p.toolParam));
  for (const name of toolParamNames) {
    if (!mappedToolParams.has(name)) {
      mismatches.push(`${binding.toolName}.${name}: present in the tool schema but not mapped to a registry target`);
    }
  }
  // 3. Every registry primitive parameter is targeted exactly once.
  const targeted = new Map<string, number>();
  for (const mapping of binding.params) {
    if (!toolParamNames.includes(mapping.toolParam)) {
      mismatches.push(
        `${binding.toolName}.${mapping.toolParam}: mapped but absent from the tool schema`,
      );
      continue;
    }
    if (mapping.target.kind === "primitive-param") {
      const targetName = mapping.target.name;
      if (!registryParams.has(targetName)) {
        mismatches.push(
          `${binding.toolName}.${mapping.toolParam}: target registry parameter ${binding.capabilityId}.${targetName} is not registered`,
        );
      }
      targeted.set(targetName, (targeted.get(targetName) ?? 0) + 1);
    }
  }
  for (const registryParam of registryParams.keys()) {
    const count = targeted.get(registryParam) ?? 0;
    if (count === 0) {
      mismatches.push(
        `${binding.capabilityId}.${registryParam}: registry-resolvable parameter has no tool-surface source`,
      );
    } else if (count > 1) {
      mismatches.push(
        `${binding.capabilityId}.${registryParam}: targeted by ${count} tool parameters (expected 1)`,
      );
    }
  }
  return mismatches;
}

/**
 * Check the whole mapping table plus the assertion templates.
 *
 * Also enforces that every assertion-template variant is a real registry enum
 * value, so a template cannot name a member the capability does not resolve.
 */
export function checkCapabilityConsistency(
  defs: readonly ToolDescriptor[] = listTools(),
  bindings: readonly FamilyToolBinding[] = CAPABILITY_TOOL_BINDINGS,
  templates = CAPABILITY_ASSERTION_TEMPLATES,
): string[] {
  const mismatches: string[] = [];
  for (const binding of bindings) {
    mismatches.push(...checkFamilyBindingConsistency(binding, defs));
  }

  for (const template of templates) {
    const binding = bindings.find((candidate) => candidate.capabilityId === template.capabilityId);
    if (binding === undefined) {
      mismatches.push(`assertion template ${template.capabilityId}: no tool binding maps this family`);
      continue;
    }
    const definition = getPrimitive(template.capabilityId);
    if (definition === undefined) {
      mismatches.push(`assertion template ${template.capabilityId}: family is not registered`);
      continue;
    }
    if (definition.version !== template.familyVersion) {
      mismatches.push(
        `assertion template ${template.capabilityId}: familyVersion ${template.familyVersion} != registry ${definition.version}`,
      );
    }
    const enumParam = definition.parameters.find(
      (p: PrimitiveParameter) => p.name === binding.enumParam.registryParam,
    );
    const enumValues = enumParam?.enumValues ?? [];
    for (const anchor of template.anchors) {
      if (!enumValues.includes(anchor.variant)) {
        mismatches.push(
          `assertion template ${template.capabilityId}.${anchor.variant}: variant is not a registry enum value [${enumValues.join(",")}]`,
        );
      }
    }
  }
  return mismatches;
}

/** Look up a binding by capability id. */
export function bindingFor(capabilityId: string): FamilyToolBinding | undefined {
  return CAPABILITY_TOOL_BINDINGS.find((binding) => binding.capabilityId === capabilityId);
}

// Re-exported so a single test can assert both layers are loaded.
export { getTool, assertionTemplateFor };
