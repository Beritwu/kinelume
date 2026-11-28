// S7 (VM-REQ-RUNTIME-ASSET-SEPARATION-001 A03/A05/A17) — the single V2 adapter
// for the 16 built-in Style Packs (RA-02 / RA-23).
//
// A built-in Style Pack is NOT a second execution path. It is adapted into the
// exact same Library V2 `style-pack` envelope an independently installed pack
// uses, so both sources pass through:
//
//   decodeLibraryEnvelope -> evaluateLibraryCompatibility -> planLibraryMaterialization
//
// The adapter emits pure data only: `schemaVersion: 2`, `kind: "style-pack"`,
// `starterInstances`, `introInstances`, `outroInstances`, `palette`, typed
// `parameters` and a deterministic `pin.digest` over the full immutable payload.
// `pin.id`, `pin.version` and `content.packId` preserve the original pack
// identity; the original starter/intro/outro templates and the headline /
// subhead / brand / palette overrides are preserved exactly.
//
// `provenance.sourceUrl` is the only source label (`bundled://style-pack/<id>`);
// it is part of the immutable payload, so it cannot be rewritten after install.
// Mutable install facts live outside the package bytes.

import { getComponentDescriptor } from "../frame-component/index.js";
import {
  LibraryError,
  type LibraryItemPin,
  type LibraryParameterSlot,
  type LibraryProvenance,
  type LibraryPublicationEnvelopeV2,
  type LibraryRequiresV2,
  type LibraryScope,
  type LibraryStylePackContent,
  type LibraryStylePackParameterBinding,
  type LibraryVisualQaProof,
  type RecipeInstanceSpec,
} from "../library/contract.js";
import { computeLibraryPayloadDigest } from "../library/digest.js";
import { validateLibraryEnvelopeV2 } from "../library/validation.js";
import { type StylePackCapabilityPreset, type StylePackManifest } from "./contract.js";
import { getStylePackById, listBuiltinStylePacks } from "./catalog.js";
import { instantiateStylePack } from "./template.js";
import { assertValidStylePackManifest } from "./validation.js";

/** The source label every bundled Style Pack declares in its immutable payload. */
export const BUNDLED_STYLE_PACK_SOURCE_PREFIX = "bundled://style-pack/";

/** The V2 adapter build identity (recorded in provenance/converter metadata). */
export const STYLE_PACK_V2_ADAPTER_BUILD = "style-pack-v2-adapter@1";

export interface StylePackV2AdapterOptions {
  /** Immutable source label; defaults to `bundled://style-pack/<id>`. */
  readonly sourceUrl?: string;
  /** Immutable upstream reference; defaults to `bundled:<id>@<version>`. */
  readonly upstreamRef?: string;
  /** Immutable license declaration; defaults to `bundled`. */
  readonly license?: string;
  /** Immutable attribution; defaults to the pack title. */
  readonly attribution?: string;
  /** Immutable declared scope; defaults to `global`. */
  readonly declaredScope?: LibraryScope;
  /** Host adapter id every built-in pack requires; defaults to `remotion`. */
  readonly adapterId?: string;
  /** Optional minimum host adapter build. */
  readonly minAdapterBuild?: string;
  /** Optional declared host feature requirements. */
  readonly requiredFeatures?: readonly string[];
  /**
   * A real, locally verified Visual QA proof. Omitted by default: a bundled
   * Style Pack must never fabricate `passed: true` without evidence.
   */
  readonly proof?: LibraryVisualQaProof;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function cloneParams(params: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(params)) as Record<string, unknown>;
}

/**
 * Convert one instantiated preset list into stable instance specs. Instance ids
 * are prefixed per template because `starter`/`intro`/`outro` are validated as
 * one unique namespace, and remain deterministic across runs.
 */
function presetsToInstances(
  presets: readonly StylePackCapabilityPreset[],
  template: "starter" | "intro" | "outro",
): readonly RecipeInstanceSpec[] {
  return presets.map((preset, index) => ({
    instanceId: `${template}-${index}-${slug(preset.capabilityId)}`,
    capabilityId: preset.capabilityId,
    componentVersion: preset.version,
    params: cloneParams(preset.params),
  }));
}

function kineticParams(
  instances: readonly RecipeInstanceSpec[],
): Readonly<Record<string, unknown>> {
  const kinetic = instances.find((instance) => instance.capabilityId === "vcg.type.kinetic");
  return kinetic?.params ?? {};
}

/**
 * Adapt ONE Style Pack into a schema-verified Library V2 `style-pack` envelope.
 *
 * PURE and deterministic: no wall clock, no randomness, no network. Re-adapting
 * the same pack with the same options yields byte-identical payloads and pin
 * digests.
 */
export function adaptStylePackToLibraryEnvelopeV2(
  pack: StylePackManifest,
  options: StylePackV2AdapterOptions = {},
): LibraryPublicationEnvelopeV2 {
  assertValidStylePackManifest(pack);

  // Use the existing template instantiation so headline/subhead defaults,
  // bookend layout and palette overrides keep their exact authored semantics.
  const starterInstances = presetsToInstances(instantiateStylePack(pack, {}), "starter");
  const introInstances = presetsToInstances(
    instantiateStylePack(pack, { template: "intro" }),
    "intro",
  );
  const outroInstances = presetsToInstances(
    instantiateStylePack(pack, { template: "outro" }),
    "outro",
  );

  const starterCopy = kineticParams(starterInstances);
  const headlineDefault =
    typeof starterCopy["headline"] === "string" ? starterCopy["headline"] : pack.title;
  const subheadDefault =
    typeof starterCopy["subhead"] === "string" ? (starterCopy["subhead"] as string) : "";

  const parameters: readonly LibraryParameterSlot[] = Object.freeze([
    { name: "headline", type: "string", defaultValue: headlineDefault },
    { name: "subhead", type: "string", defaultValue: subheadDefault },
    { name: "accent", type: "color", defaultValue: pack.palette.accent },
    // Brand overrides map onto the kinetic title layer's existing parameters.
    { name: "logoAssetHash", type: "asset-ref" },
    { name: "fontAssetHash", type: "asset-ref" },
  ]);

  const parameterBindings: readonly LibraryStylePackParameterBinding[] = Object.freeze([
    { slot: "accent", parameter: "accentColor" },
  ]);

  const palette: Record<string, string> = {
    background: pack.palette.background,
    surface: pack.palette.surface,
    primary: pack.palette.primary,
    secondary: pack.palette.secondary,
    accent: pack.palette.accent,
    text: pack.palette.text,
  };

  const content: LibraryStylePackContent = {
    kind: "style-pack",
    packId: pack.id,
    palette,
    starterInstances,
    introInstances,
    outroInstances,
    parameterBindings,
  };

  // `requires.componentVersions` may only name registry-known components; the
  // built-in camera/transition primitives are carried as instances and locked
  // by the materialized dependency lock instead.
  const componentVersions: Record<string, string> = {};
  for (const instance of [...starterInstances, ...introInstances, ...outroInstances]) {
    if (getComponentDescriptor(instance.capabilityId) === null) continue;
    componentVersions[instance.capabilityId] = instance.componentVersion ?? "1";
  }

  const requires: LibraryRequiresV2 = Object.freeze({
    adapterId: options.adapterId ?? "remotion",
    ...(options.minAdapterBuild !== undefined ? { minAdapterBuild: options.minAdapterBuild } : {}),
    componentVersions: Object.freeze(componentVersions),
    ...(options.requiredFeatures !== undefined
      ? { requiredFeatures: Object.freeze([...options.requiredFeatures]) }
      : {}),
    schemaVersion: 2,
  });

  const provenance: LibraryProvenance = Object.freeze({
    sourceUrl: options.sourceUrl ?? `${BUNDLED_STYLE_PACK_SOURCE_PREFIX}${pack.id}`,
    upstreamRef: options.upstreamRef ?? `bundled:${pack.id}@${pack.version}`,
    license: options.license ?? "bundled",
    attribution: options.attribution ?? pack.title,
    converterBuild: STYLE_PACK_V2_ADAPTER_BUILD,
  });

  const declaredScope: LibraryScope = options.declaredScope ?? { kind: "global" };

  const payload = {
    schemaVersion: 2 as const,
    kind: "style-pack" as const,
    requires,
    dependencies: Object.freeze([]),
    parameters,
    content,
    provenance,
    declaredScope,
    metadata: {
      // Display facts only. Nothing here is interpreted as executable input.
      stylePack: {
        id: pack.id,
        version: pack.version,
        title: pack.title,
        summary: pack.summary,
        tier: pack.tier,
        tags: [...pack.tags],
        typography: pack.typography,
        motionProfile: pack.motionProfile,
        recommendedCapabilities: [...pack.recommendedCapabilities],
        controls: pack.controls,
        templateCopy: pack.templateCopy ?? {},
        previewFrames: [...pack.previewFrames],
      },
    },
  };

  const digest = computeLibraryPayloadDigest(payload);
  const pin: LibraryItemPin = Object.freeze({
    id: pack.id,
    version: pack.version,
    digest,
  });

  const envelope: LibraryPublicationEnvelopeV2 = {
    pin,
    kind: "style-pack",
    title: pack.title,
    description: pack.summary,
    tags: Object.freeze([...pack.tags]),
    scope: declaredScope,
    provenance,
    requires,
    payload,
    ...(options.proof !== undefined ? { proof: options.proof } : {}),
  };

  const validation = validateLibraryEnvelopeV2(envelope);
  if (!validation.valid) {
    throw new LibraryError(
      "LIBRARY_INVALID_INPUT",
      `Built-in Style Pack ${JSON.stringify(pack.id)} did not adapt to a valid V2 envelope: ${validation.issues
        .map(
          (issue) =>
            `${issue.path.length === 0 ? "<root>" : issue.path} (${issue.code}): ${issue.message}`,
        )
        .join("; ")}`,
    );
  }
  return envelope;
}

/** Adapt every built-in Style Pack, in catalog order. */
export function listBuiltinStylePackEnvelopesV2(
  options: StylePackV2AdapterOptions = {},
): readonly LibraryPublicationEnvelopeV2[] {
  return Object.freeze(
    listBuiltinStylePacks().map((pack) => adaptStylePackToLibraryEnvelopeV2(pack, options)),
  );
}

/** Adapt one built-in Style Pack by its original id (no alias is invented). */
export function getBuiltinStylePackEnvelopeV2(
  packId: string,
  options: StylePackV2AdapterOptions = {},
): LibraryPublicationEnvelopeV2 | null {
  const pack = getStylePackById(packId);
  return pack === undefined ? null : adaptStylePackToLibraryEnvelopeV2(pack, options);
}

/** True when `value` is a valid V2 style-pack envelope (built-in or installed). */
export function isStylePackEnvelopeV2(value: unknown): value is LibraryPublicationEnvelopeV2 {
  return (
    isRecord(value) &&
    value["kind"] === "style-pack" &&
    isRecord(value["payload"]) &&
    value["payload"]["kind"] === "style-pack" &&
    value["payload"]["schemaVersion"] === 2 &&
    validateLibraryEnvelopeV2(value).valid
  );
}
