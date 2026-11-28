// CLOSURE-S1 — real consumption of pure-data algorithmic StylePack V2 packages.
//
// A `style-pack` V2 payload may be TEMPLATE-backed (`starterInstances`) or
// ALGORITHMIC (`algorithmId` + closed `data`). This module consumes the
// algorithmic shape directly: validated slot overrides are merged into `data`,
// the authoritative art-style schema re-validates the result fail-closed, and
// the exact `vcg.art.*` capability invocation for `@motion/renderer-native` is
// produced. No frame is drawn here; the host algorithm renders it.

import {
  LibraryError,
  type LibraryItemPin,
  type LibraryParameterSlot,
  type LibraryPublicationEnvelopeV2,
} from "../library/contract.js";
import type { SelectorCandidate } from "../selector/contract.js";
import { isArtStyleAlgorithmId, validateArtStyleParams } from "./contract.js";
import type { ArtStyleAlgorithmId } from "./contract.js";

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const CAS_ADDRESS = /^sha256:[0-9a-f]{64}$/;

/** Layout for the produced renderer invocation. */
export interface MaterializeV2StylePackOptions {
  readonly width?: number;
  readonly height?: number;
  readonly x?: number;
  readonly y?: number;
  readonly zIndex?: number;
}

/** The exact capability invocation `@motion/renderer-native` mounts. */
export interface V2StylePackInvocation {
  readonly capabilityId: ArtStyleAlgorithmId;
  readonly componentVersion: string;
  readonly params: Readonly<Record<string, unknown>>;
}

export interface MaterializedV2StylePackEffect {
  readonly pin: LibraryItemPin;
  readonly algorithmId: ArtStyleAlgorithmId;
  readonly variantId: string;
  /** The validated, fully-resolved algorithm parameter object. */
  readonly params: Readonly<Record<string, unknown>>;
  /** The caller's validated slot overrides (exactly what was supplied). */
  readonly slotOverrides: Readonly<Record<string, unknown>>;
  readonly invocation: V2StylePackInvocation;
}

export interface ToSelectorCandidateOptions {
  /** Whether the envelope is already installed/active. Defaults to `true`. */
  readonly ready?: boolean;
}

function overrideError(message: string): never {
  throw new LibraryError("LIBRARY_INVALID_PARAMETER_OVERRIDE", message);
}

function validateSlotOverride(slot: LibraryParameterSlot, value: unknown): void {
  const label = `parameter ${JSON.stringify(slot.name)}`;
  switch (slot.type) {
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        overrideError(`${label} must be a finite number`);
      }
      if (slot.min !== undefined && value < slot.min) {
        overrideError(`${label} must be >= ${slot.min}`);
      }
      if (slot.max !== undefined && value > slot.max) {
        overrideError(`${label} must be <= ${slot.max}`);
      }
      return;
    }
    case "boolean": {
      if (typeof value !== "boolean") overrideError(`${label} must be a boolean`);
      return;
    }
    case "enum": {
      if (typeof value !== "string") overrideError(`${label} must be a string`);
      if (slot.enum !== undefined && !slot.enum.includes(value)) {
        overrideError(`${label} must be one of ${JSON.stringify(slot.enum)}`);
      }
      return;
    }
    case "color": {
      if (typeof value !== "string" || !HEX_COLOR.test(value)) {
        overrideError(`${label} must be a hex colour`);
      }
      return;
    }
    case "asset-ref": {
      if (typeof value !== "string" || !CAS_ADDRESS.test(value)) {
        overrideError(`${label} must be a sha256 CAS address`);
      }
      return;
    }
    case "string": {
      if (typeof value !== "string") overrideError(`${label} must be a string`);
      return;
    }
    default: {
      const exhaustive: never = slot.type;
      overrideError(`unsupported parameter type ${String(exhaustive)}`);
    }
  }
}

/**
 * Materialize one algorithmic StylePack into a validated `vcg.art.*` invocation.
 *
 * @throws {LibraryError} `LIBRARY_INVALID_PARAMETER_OVERRIDE` for an unknown
 *   slot, a wrong type/range/enum value, or art data that fails the closed
 *   algorithm schema.
 */
export function materializeV2StylePackEffect(
  envelope: LibraryPublicationEnvelopeV2,
  paramOverrides: Readonly<Record<string, unknown>> = {},
  options: MaterializeV2StylePackOptions = {},
): MaterializedV2StylePackEffect {
  const payload = envelope.payload;
  if (payload.kind !== "style-pack") {
    overrideError(
      `package ${envelope.pin.id} is ${JSON.stringify(payload.kind)}, not a style-pack`,
    );
  }
  const content = payload.content;
  if (content.kind !== "style-pack" || !("algorithmId" in content)) {
    overrideError(
      `package ${envelope.pin.id} is a template style-pack; it has no algorithmId to materialize`,
    );
  }
  const algorithmId = content.algorithmId;
  if (!isArtStyleAlgorithmId(algorithmId)) {
    overrideError(
      `package ${envelope.pin.id} declares unknown algorithm ${JSON.stringify(algorithmId)}`,
    );
  }

  const data = content.data;
  const slots = new Map(payload.parameters.map((slot) => [slot.name, slot]));
  const resolvedOverrides: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(paramOverrides)) {
    const slot = slots.get(name);
    if (slot === undefined) {
      overrideError(
        `unknown parameter ${JSON.stringify(name)} for ${envelope.pin.id}; declared slots are ${payload.parameters
          .map((entry) => entry.name)
          .join(", ")}`,
      );
    }
    validateSlotOverride(slot, value);
    if (!Object.prototype.hasOwnProperty.call(data, name)) {
      overrideError(
        `parameter ${JSON.stringify(name)} is declared but not part of the closed ${algorithmId} data schema`,
      );
    }
    resolvedOverrides[name] = value;
  }

  for (const slot of payload.parameters) {
    if (
      slot.required === true &&
      slot.defaultValue === undefined &&
      !(slot.name in resolvedOverrides)
    ) {
      overrideError(`required parameter ${JSON.stringify(slot.name)} is missing`);
    }
  }

  const merged: Record<string, unknown> = { ...data, ...resolvedOverrides };
  const validation = validateArtStyleParams(algorithmId, merged);
  if (!validation.valid) {
    overrideError(
      `art style parameters are invalid: ${validation.issues
        .map((issue) => `${issue.path || "<root>"} (${issue.code}): ${issue.message}`)
        .join("; ")}`,
    );
  }

  const componentVersion = payload.requires.componentVersions?.[algorithmId] ?? "1";
  const invocationParams: Record<string, unknown> = {
    width: options.width ?? 1920,
    height: options.height ?? 1080,
    x: options.x ?? 0,
    y: options.y ?? 0,
    zIndex: options.zIndex ?? 0,
    ...merged,
  };

  return Object.freeze({
    pin: envelope.pin,
    algorithmId,
    variantId: content.variantId,
    params: Object.freeze({ ...merged }),
    slotOverrides: Object.freeze(resolvedOverrides),
    invocation: Object.freeze({
      capabilityId: algorithmId,
      componentVersion,
      params: Object.freeze(invocationParams),
    }),
  });
}

/**
 * Project a V2 envelope onto the renderer-free `SelectorCandidate` shape used by
 * the three-stage `SelectorPort` pipeline.
 */
export function toSelectorCandidate(
  envelope: LibraryPublicationEnvelopeV2,
  options: ToSelectorCandidateOptions = {},
): SelectorCandidate {
  const payload = envelope.payload;
  return Object.freeze({
    pin: envelope.pin,
    kind: envelope.kind,
    title: envelope.title,
    description: envelope.description,
    tags: envelope.tags,
    ready: options.ready ?? true,
    license: payload.provenance.license,
    declaredScope: payload.declaredScope,
    ...(payload.selectionMeta !== undefined ? { selectionMeta: payload.selectionMeta } : {}),
  });
}
