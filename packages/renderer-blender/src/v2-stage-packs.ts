// M3-02 — Library V2 parameterized Blender stage packs.
//
// Source of truth:
//   docs/construction/VM-ECOSYSTEM-V2/M3-02-blender-api-and-v2-packs.md §1.1.
//
// The three M3-01 PBR stages are exposed as *declarative* descriptors: every
// knob a caller may set is a typed slot with a documented default and range, so
// a low-cost model can compose a real Blender shot without writing a single
// line of `bpy`. `materializeBlenderStageRequest` is the only entry point from
// slot values to a ready-to-render `BlenderSceneDocument`, and it fails closed:
// unknown slots, wrong types, out-of-range numbers and malformed colours are
// rejected with a typed `BlenderRendererError`.

import {
  BLENDER_SCENE_KIND,
  type BlenderRenderSettingsInput,
  type BlenderSceneDocument,
  type BlenderSceneSlots,
  type BlenderStagePreset,
} from "./contracts.js";
import { normalizeBlenderSceneDocument } from "./blender-adapter.js";
import type { CameraTrajectory, CinematicCameraRigInput, Vec3 } from "./camera-rig.js";
import { BlenderRendererError } from "./errors.js";

/** Version stamped on every built-in V2 stage pack descriptor. */
export const BLENDER_STAGE_PACK_VERSION = "2.0.0";

/** Stable ids of the built-in Library V2 Blender stage packs. */
export const BLENDER_STAGE_PACK_IDS = [
  "blender.frosted-glass-showcase",
  "blender.obsidian-metal-data-stage",
  "blender.storybook-miniature-diorama",
] as const;

/** Compile-time union derived from {@link BLENDER_STAGE_PACK_IDS}. */
export type BlenderStagePackId = (typeof BLENDER_STAGE_PACK_IDS)[number];

/** Every slot key a built-in stage pack declares. */
export const BLENDER_STAGE_PACK_SLOT_KEYS = [
  "title",
  "accentColor",
  "primaryColor",
  "secondaryColor",
  "values",
  "lightIntensity",
  "roughness",
  "metallic",
  "cameraPreset",
  "focalLengthMm",
  "fStop",
  "transparentBackground",
] as const;

/** Compile-time union derived from {@link BLENDER_STAGE_PACK_SLOT_KEYS}. */
export type BlenderStagePackSlotKey = (typeof BLENDER_STAGE_PACK_SLOT_KEYS)[number];

/** Supported camera presets used by the built-in stage packs. */
export const BLENDER_STAGE_CAMERA_PRESETS = [
  "hero-dolly-in",
  "orbit-reveal",
  "static-hero",
] as const;

/** Compile-time union derived from {@link BLENDER_STAGE_CAMERA_PRESETS}. */
export type BlenderStageCameraPreset = (typeof BLENDER_STAGE_CAMERA_PRESETS)[number];

/** Aspect ratios a stage pack is designed for. */
export const BLENDER_STAGE_ASPECTS = ["16:9", "9:16", "1:1"] as const;

/** Compile-time union derived from {@link BLENDER_STAGE_ASPECTS}. */
export type BlenderStageAspect = (typeof BLENDER_STAGE_ASPECTS)[number];

/** Editorial tempo a stage is tuned for. */
export type BlenderStageTempo = "calm" | "measured" | "energetic";

/** Selection metadata a model reads before choosing a stage pack. */
export interface BlenderStageSelectionMeta {
  readonly intentSummary: string;
  readonly domains: readonly string[];
  readonly supportedAspects: readonly BlenderStageAspect[];
  readonly recommendedFrames: {
    readonly min: number;
    readonly max: number;
  };
  readonly tempo: BlenderStageTempo;
  readonly negativeUseCases: readonly string[];
}

/** A scalar/list slot type. */
export type BlenderStagePackSlotType =
  "string" | "color" | "number" | "boolean" | "numberList" | "enum";

interface BlenderStagePackSlotBase {
  readonly key: BlenderStagePackSlotKey;
  readonly label: string;
  readonly description: string;
  /** True when the caller must supply a value (all built-in slots have defaults). */
  readonly required: boolean;
}

/** A free-form string slot. */
export interface BlenderStagePackStringSlot extends BlenderStagePackSlotBase {
  readonly type: "string";
  readonly defaultValue: string;
  readonly maxLength: number;
}

/** An sRGB `#rgb` / `#rrggbb` colour slot. */
export interface BlenderStagePackColorSlot extends BlenderStagePackSlotBase {
  readonly type: "color";
  readonly defaultValue: string;
}

/** A bounded numeric slot. */
export interface BlenderStagePackNumberSlot extends BlenderStagePackSlotBase {
  readonly type: "number";
  readonly defaultValue: number;
  readonly minimum: number;
  readonly maximum: number;
  readonly integer: boolean;
}

/** A boolean toggle slot. */
export interface BlenderStagePackBooleanSlot extends BlenderStagePackSlotBase {
  readonly type: "boolean";
  readonly defaultValue: boolean;
}

/** A bounded, homogeneous numeric list slot. */
export interface BlenderStagePackNumberListSlot extends BlenderStagePackSlotBase {
  readonly type: "numberList";
  readonly defaultValue: readonly number[];
  readonly minItems: number;
  readonly maxItems: number;
  readonly minimum: number;
  readonly maximum: number;
}

/** A string enum slot. */
export interface BlenderStagePackEnumSlot extends BlenderStagePackSlotBase {
  readonly type: "enum";
  readonly defaultValue: string;
  readonly values: readonly string[];
}

/** The discriminated union of every supported slot definition. */
export type BlenderStagePackSlot =
  | BlenderStagePackStringSlot
  | BlenderStagePackColorSlot
  | BlenderStagePackNumberSlot
  | BlenderStagePackBooleanSlot
  | BlenderStagePackNumberListSlot
  | BlenderStagePackEnumSlot;

/** A Library V2 parameterized Blender stage descriptor. */
export interface BlenderStagePackDescriptor {
  /** Stable id, e.g. `blender.frosted-glass-showcase`. */
  readonly id: BlenderStagePackId;
  /** Descriptor version (bumped on any slot/default change). */
  readonly version: string;
  /** The M3-01 PBR stage this pack drives. */
  readonly stage: BlenderStagePreset;
  readonly title: string;
  readonly description: string;
  /** Typed parameter slots, in declaration order. */
  readonly slots: readonly BlenderStagePackSlot[];
  /** Guidance a selection model uses to match a brief to this pack. */
  readonly selectionMeta: BlenderStageSelectionMeta;
  /** Cycles samples applied when `renderSettings.samples` is not overridden. */
  readonly defaultSamples: number;
}

/** Slot values supplied to {@link materializeBlenderStageRequest}. */
export type BlenderStagePackOverrides = Readonly<Record<string, unknown>>;

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function invalidInput(message: string): never {
  throw new BlenderRendererError("BLENDER_INVALID_INPUT", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SLOT_METADATA: Readonly<
  Record<BlenderStagePackSlotKey, { readonly label: string; readonly description: string }>
> = Object.freeze({
  title: { label: "Title", description: "Headline rendered on the stage screen." },
  accentColor: { label: "Accent colour", description: "Emissive accent for UI and rim light." },
  primaryColor: {
    label: "Primary colour",
    description: "First palette colour used by the stage backdrop.",
  },
  secondaryColor: {
    label: "Secondary colour",
    description: "Second palette colour used by the stage props.",
  },
  values: {
    label: "Data values",
    description: "Normalized bar heights (one per series) for data-driven stages.",
  },
  lightIntensity: {
    label: "Light intensity",
    description: "Key-light strength multiplier.",
  },
  roughness: {
    label: "Roughness",
    description: "PBR surface roughness in [0, 1] (0 = mirror, 1 = matte).",
  },
  metallic: {
    label: "Metallic",
    description: "PBR metalness in [0, 1].",
  },
  cameraPreset: {
    label: "Camera preset",
    description: "Cinematic camera move applied across the shot.",
  },
  focalLengthMm: {
    label: "Focal length (mm)",
    description: "Lens focal length in millimetres.",
  },
  fStop: {
    label: "Aperture (f-stop)",
    description: "Physical aperture; lower values create shallower depth of field.",
  },
  transparentBackground: {
    label: "Transparent background",
    description: "When true the PNG is RGBA with a transparent world background.",
  },
});

interface StagePackSlotDefaults {
  readonly title: string;
  readonly accentColor: string;
  readonly primaryColor: string;
  readonly secondaryColor: string;
  readonly values: readonly number[];
  readonly lightIntensity: number;
  readonly roughness: number;
  readonly metallic: number;
  readonly cameraPreset: BlenderStageCameraPreset;
  readonly focalLengthMm: number;
  readonly fStop: number;
  readonly transparentBackground: boolean;
}

function meta(key: BlenderStagePackSlotKey): { label: string; description: string } {
  return SLOT_METADATA[key];
}

/** Build the full 12-slot definition list with pack-specific defaults. */
function buildSlots(defaults: StagePackSlotDefaults): readonly BlenderStagePackSlot[] {
  return [
    {
      key: "title",
      type: "string",
      ...meta("title"),
      required: false,
      defaultValue: defaults.title,
      maxLength: 200,
    },
    {
      key: "accentColor",
      type: "color",
      ...meta("accentColor"),
      required: false,
      defaultValue: defaults.accentColor,
    },
    {
      key: "primaryColor",
      type: "color",
      ...meta("primaryColor"),
      required: false,
      defaultValue: defaults.primaryColor,
    },
    {
      key: "secondaryColor",
      type: "color",
      ...meta("secondaryColor"),
      required: false,
      defaultValue: defaults.secondaryColor,
    },
    {
      key: "values",
      type: "numberList",
      ...meta("values"),
      required: false,
      defaultValue: [...defaults.values],
      minItems: 1,
      maxItems: 32,
      minimum: 0,
      maximum: 1_000,
    },
    {
      key: "lightIntensity",
      type: "number",
      ...meta("lightIntensity"),
      required: false,
      defaultValue: defaults.lightIntensity,
      minimum: 0,
      maximum: 1_000,
      integer: false,
    },
    {
      key: "roughness",
      type: "number",
      ...meta("roughness"),
      required: false,
      defaultValue: defaults.roughness,
      minimum: 0,
      maximum: 1,
      integer: false,
    },
    {
      key: "metallic",
      type: "number",
      ...meta("metallic"),
      required: false,
      defaultValue: defaults.metallic,
      minimum: 0,
      maximum: 1,
      integer: false,
    },
    {
      key: "cameraPreset",
      type: "enum",
      ...meta("cameraPreset"),
      required: false,
      defaultValue: defaults.cameraPreset,
      values: BLENDER_STAGE_CAMERA_PRESETS,
    },
    {
      key: "focalLengthMm",
      type: "number",
      ...meta("focalLengthMm"),
      required: false,
      defaultValue: defaults.focalLengthMm,
      minimum: 14,
      maximum: 200,
      integer: false,
    },
    {
      key: "fStop",
      type: "number",
      ...meta("fStop"),
      required: false,
      defaultValue: defaults.fStop,
      minimum: 0.7,
      maximum: 22,
      integer: false,
    },
    {
      key: "transparentBackground",
      type: "boolean",
      ...meta("transparentBackground"),
      required: false,
      defaultValue: defaults.transparentBackground,
    },
  ];
}

const HERO_DOLLY_IN: CinematicCameraRigInput = {
  focalLengthMm: 50,
  sensorWidthMm: 36,
  trajectory: "dolly",
  easing: "ease-in-out",
  startPosition: { x: 6, y: -7, z: 3.2 },
  target: { x: 0, y: 0, z: 1 },
  travelDistance: 2,
  dof: { enabled: true, fStop: 2 },
  motionBlur: { enabled: true, shutter: 0.5 },
};

const ORBIT_REVEAL: CinematicCameraRigInput = {
  focalLengthMm: 35,
  sensorWidthMm: 36,
  trajectory: "orbit",
  easing: "ease-in-out",
  startPosition: { x: 6, y: -6, z: 3.5 },
  target: { x: 0, y: 0, z: 1 },
  orbitDegrees: 60,
  dof: { enabled: true, fStop: 2.8 },
  motionBlur: { enabled: true, shutter: 0.5 },
};

const STATIC_HERO: CinematicCameraRigInput = {
  focalLengthMm: 85,
  sensorWidthMm: 36,
  trajectory: "static",
  easing: "ease-in-out",
  startPosition: { x: 0, y: -8, z: 3 },
  target: { x: 0, y: 0, z: 1 },
  dof: { enabled: true, fStop: 2.8 },
  motionBlur: { enabled: false, shutter: 0.5 },
};

const CAMERA_PRESET_RIGS: Readonly<Record<BlenderStageCameraPreset, CinematicCameraRigInput>> =
  Object.freeze({
    "hero-dolly-in": HERO_DOLLY_IN,
    "orbit-reveal": ORBIT_REVEAL,
    "static-hero": STATIC_HERO,
  });

const FROSTED_GLASS_PACK: BlenderStagePackDescriptor = {
  id: "blender.frosted-glass-showcase",
  version: BLENDER_STAGE_PACK_VERSION,
  stage: "frosted-glass-showcase",
  title: "Frosted Glass Showcase",
  description:
    "Refractive frosted-glass panels on a dark studio stage for premium product and brand reveals.",
  slots: buildSlots({
    title: "Frosted Glass Showcase",
    accentColor: "#67e8f9",
    primaryColor: "#22d3ee",
    secondaryColor: "#a78bfa",
    values: [0.18, 0.42, 0.76, 0.58, 0.31, 0.64],
    lightIntensity: 4,
    roughness: 0.05,
    metallic: 0,
    cameraPreset: "hero-dolly-in",
    focalLengthMm: 50,
    fStop: 2,
    transparentBackground: true,
  }),
  selectionMeta: {
    intentSummary:
      "Film-grade frosted-glass product reveal with soft refraction, caustics and premium translucency.",
    domains: ["product", "brand", "saas", "hardware"],
    supportedAspects: BLENDER_STAGE_ASPECTS,
    recommendedFrames: { min: 48, max: 240 },
    tempo: "measured",
    negativeUseCases: [
      "fast-cut social montage",
      "dense multi-series data charts",
      "flat 2D explainer",
    ],
  },
  defaultSamples: 32,
};

const OBSIDIAN_METAL_PACK: BlenderStagePackDescriptor = {
  id: "blender.obsidian-metal-data-stage",
  version: BLENDER_STAGE_PACK_VERSION,
  stage: "obsidian-metal-data-stage",
  title: "Obsidian Metal Data Stage",
  description:
    "Polished obsidian and brushed-metal data plinths for enterprise dashboards and financial storytelling.",
  slots: buildSlots({
    title: "Obsidian Metal Data Stage",
    accentColor: "#f59e0b",
    primaryColor: "#0b0f19",
    secondaryColor: "#1f2937",
    values: [0.9, 0.65, 0.4, 0.8, 0.25],
    lightIntensity: 3,
    roughness: 0.22,
    metallic: 0.95,
    cameraPreset: "orbit-reveal",
    focalLengthMm: 35,
    fStop: 4,
    transparentBackground: false,
  }),
  selectionMeta: {
    intentSummary:
      "High-contrast obsidian/metal data stage with an orbiting hero camera for analytics and finance narratives.",
    domains: ["data", "finance", "enterprise", "dashboard"],
    supportedAspects: BLENDER_STAGE_ASPECTS,
    recommendedFrames: { min: 60, max: 300 },
    tempo: "calm",
    negativeUseCases: ["playful kids content", "warm lifestyle b-roll", "hand-drawn illustration"],
  },
  defaultSamples: 48,
};

const STORYBOOK_PACK: BlenderStagePackDescriptor = {
  id: "blender.storybook-miniature-diorama",
  version: BLENDER_STAGE_PACK_VERSION,
  stage: "storybook-miniature-diorama",
  title: "Storybook Miniature Diorama",
  description:
    "A warm tilt-shift miniature diorama for education, onboarding and narrative explainers.",
  slots: buildSlots({
    title: "Storybook Miniature Diorama",
    accentColor: "#fb7185",
    primaryColor: "#fbbf24",
    secondaryColor: "#34d399",
    values: [0.3, 0.55, 0.7, 0.45],
    lightIntensity: 5,
    roughness: 0.55,
    metallic: 0.05,
    cameraPreset: "static-hero",
    focalLengthMm: 85,
    fStop: 5.6,
    transparentBackground: false,
  }),
  selectionMeta: {
    intentSummary:
      "Charming tilt-shift miniature diorama with warm storybook lighting for narrative explainers.",
    domains: ["education", "storytelling", "kids", "onboarding"],
    supportedAspects: BLENDER_STAGE_ASPECTS,
    recommendedFrames: { min: 36, max: 180 },
    tempo: "energetic",
    negativeUseCases: [
      "enterprise data dashboards",
      "photoreal product photography",
      "dark cinematic thriller",
    ],
  },
  defaultSamples: 32,
};

/** The 3 built-in Library V2 Blender stage packs. */
export const BUILTIN_BLENDER_STAGE_PACKS: readonly BlenderStagePackDescriptor[] = Object.freeze([
  FROSTED_GLASS_PACK,
  OBSIDIAN_METAL_PACK,
  STORYBOOK_PACK,
]);

const PACKS_BY_ID: ReadonlyMap<string, BlenderStagePackDescriptor> = new Map(
  BUILTIN_BLENDER_STAGE_PACKS.map((pack) => [pack.id, pack]),
);

/** Look up a built-in pack by id; returns `null` for an unknown id. */
export function getBlenderStagePack(packId: string): BlenderStagePackDescriptor | null {
  return PACKS_BY_ID.get(packId) ?? null;
}

/** Look up the built-in pack that drives `stage`. */
export function getBlenderStagePackForStage(
  stage: BlenderStagePreset,
): BlenderStagePackDescriptor | null {
  return BUILTIN_BLENDER_STAGE_PACKS.find((pack) => pack.stage === stage) ?? null;
}

function readNumber(
  slot: BlenderStagePackNumberSlot | BlenderStagePackNumberListSlot,
  value: unknown,
  label: string,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    invalidInput(`${label} must be a finite number, received ${String(value)}`);
  }
  if (slot.type === "number" && slot.integer && !Number.isInteger(value)) {
    invalidInput(`${label} must be an integer, received ${value}`);
  }
  if (value < slot.minimum || value > slot.maximum) {
    invalidInput(`${label} must be within [${slot.minimum}, ${slot.maximum}], received ${value}`);
  }
  return value;
}

function validateSlotValue(
  slot: BlenderStagePackSlot,
  value: unknown,
  packId: BlenderStagePackId,
): unknown {
  const label = `slot ${JSON.stringify(slot.key)} of pack ${JSON.stringify(packId)}`;
  switch (slot.type) {
    case "string": {
      if (typeof value !== "string") {
        invalidInput(`${label} must be a string, received ${String(value)}`);
      }
      if (value.length > slot.maxLength) {
        invalidInput(`${label} must be at most ${slot.maxLength} characters.`);
      }
      return value;
    }
    case "color": {
      if (typeof value !== "string" || !HEX_COLOR_PATTERN.test(value)) {
        invalidInput(`${label} must be a #rgb or #rrggbb colour, received ${String(value)}`);
      }
      return value;
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        invalidInput(`${label} must be a boolean, received ${String(value)}`);
      }
      return value;
    }
    case "number":
      return readNumber(slot, value, label);
    case "numberList": {
      if (!Array.isArray(value)) {
        invalidInput(`${label} must be an array of numbers.`);
      }
      if (value.length < slot.minItems || value.length > slot.maxItems) {
        invalidInput(
          `${label} must contain between ${slot.minItems} and ${slot.maxItems} entries, received ${value.length}.`,
        );
      }
      return value.map((entry, index) => readNumber(slot, entry, `${label}[${index}]`));
    }
    case "enum": {
      if (typeof value !== "string" || !slot.values.includes(value)) {
        invalidInput(
          `${label} must be one of ${slot.values.join(", ")}, received ${String(value)}`,
        );
      }
      return value;
    }
    default: {
      const exhaustive: never = slot;
      return exhaustive;
    }
  }
}

/**
 * Materialize a built-in stage pack into a validated `BlenderSceneDocument`.
 *
 * The slot record is strict: every key must be declared by the pack, and every
 * value must match its declared type/range. Omitted slots take the pack default.
 *
 * @throws {BlenderRendererError} `BLENDER_INVALID_INPUT` for an unknown pack,
 *   an unknown slot or an invalid slot value.
 */
export function materializeBlenderStageRequest(
  packId: string,
  overrides: BlenderStagePackOverrides = {},
): BlenderSceneDocument {
  const pack = getBlenderStagePack(packId);
  if (pack === null) {
    invalidInput(
      `unknown Blender stage pack ${JSON.stringify(packId)}; expected one of ${BLENDER_STAGE_PACK_IDS.join(", ")}`,
    );
  }
  if (!isRecord(overrides)) {
    invalidInput("stage pack overrides must be a plain object of slot values.");
  }

  const slotsByKey = new Map<string, BlenderStagePackSlot>(
    pack.slots.map((slot) => [slot.key, slot]),
  );
  for (const key of Object.keys(overrides)) {
    if (!slotsByKey.has(key)) {
      invalidInput(
        `unknown slot ${JSON.stringify(key)} for pack ${JSON.stringify(pack.id)}; declared slots are ${pack.slots
          .map((slot) => slot.key)
          .join(", ")}`,
      );
    }
  }

  const resolved = new Map<string, unknown>();
  for (const slot of pack.slots) {
    const override = overrides[slot.key];
    resolved.set(
      slot.key,
      override === undefined ? slot.defaultValue : validateSlotValue(slot, override, pack.id),
    );
  }

  const title = resolved.get("title");
  const accentColor = resolved.get("accentColor");
  const primaryColor = resolved.get("primaryColor");
  const secondaryColor = resolved.get("secondaryColor");
  const values = resolved.get("values");
  const lightIntensity = resolved.get("lightIntensity");
  const roughness = resolved.get("roughness");
  const metallic = resolved.get("metallic");
  const cameraPreset = resolved.get("cameraPreset");
  const focalLengthMm = resolved.get("focalLengthMm");
  const fStop = resolved.get("fStop");
  const transparentBackground = resolved.get("transparentBackground");

  if (
    typeof title !== "string" ||
    typeof accentColor !== "string" ||
    typeof primaryColor !== "string" ||
    typeof secondaryColor !== "string" ||
    !Array.isArray(values) ||
    typeof lightIntensity !== "number" ||
    typeof roughness !== "number" ||
    typeof metallic !== "number" ||
    typeof cameraPreset !== "string" ||
    typeof focalLengthMm !== "number" ||
    typeof fStop !== "number" ||
    typeof transparentBackground !== "boolean"
  ) {
    invalidInput(`pack ${JSON.stringify(pack.id)} produced an internally inconsistent slot set.`);
  }

  const preset = cameraPreset as BlenderStageCameraPreset;
  const presetRig = CAMERA_PRESET_RIGS[preset];
  const camera: CinematicCameraRigInput = {
    ...presetRig,
    focalLengthMm,
    dof: {
      ...(presetRig.dof ?? {}),
      enabled: true,
      fStop,
    },
  };

  const slots: BlenderSceneSlots = {
    title,
    accentColor,
    colors: [primaryColor, secondaryColor],
    values: values as readonly number[],
    lightIntensity,
    roughness,
    metallic,
  };

  const renderSettings: BlenderRenderSettingsInput = {
    device: "CPU",
    samples: pack.defaultSamples,
    useDenoising: false,
    transparentBackground,
  };

  return normalizeBlenderSceneDocument({
    kind: BLENDER_SCENE_KIND,
    stage: pack.stage,
    slots,
    camera,
    renderSettings,
  });
}

/** The camera trajectory a preset resolves to (exposed for selection UIs). */
export function blenderCameraPresetTrajectory(preset: BlenderStageCameraPreset): CameraTrajectory {
  return CAMERA_PRESET_RIGS[preset].trajectory;
}

/** The camera preset's default start position (exposed for selection UIs). */
export function blenderCameraPresetStartPosition(preset: BlenderStageCameraPreset): Vec3 {
  return CAMERA_PRESET_RIGS[preset].startPosition;
}

/* ------------------------------------------- CLOSURE-S1 V2 environment adapter */

/** One declared slot inside an external V2 `environment` payload. */
export interface BlenderV2ParameterSlot {
  readonly name: string;
  readonly type: string;
  readonly required?: boolean;
  readonly defaultValue?: unknown;
  readonly enum?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly description?: string;
}

/** The stage-pack content block of an external V2 `environment` payload. */
export interface BlenderV2EnvironmentContent {
  readonly kind: "environment";
  readonly engine: "blender";
  readonly stagePackId: string;
  readonly stage: string;
  readonly descriptorVersion: string;
  readonly defaultSamples: number;
  readonly pbr?: Readonly<Record<string, number>>;
  readonly cameraPresets?: readonly string[];
  readonly blenderSelectionMeta?: Readonly<Record<string, unknown>>;
}

/**
 * Structural view of a `video-master-assets` V2 `environment` package. It is
 * intentionally local (no `@motion/core` import) so the renderer stays a leaf
 * consumer of plain JSON.
 */
export interface BlenderV2EnvironmentEnvelope {
  readonly pin: {
    readonly id: string;
    readonly version: string;
    readonly digest: string;
  };
  readonly kind: string;
  readonly payload: {
    readonly kind: string;
    readonly requires: {
      readonly adapterId: string;
      readonly minAdapterBuild?: string;
    };
    readonly parameters?: readonly BlenderV2ParameterSlot[];
    readonly content: BlenderV2EnvironmentContent;
  };
}

export interface BlenderV2HostCompatibility {
  /** The concrete renderer-blender adapter build, e.g. `2.0.0`. */
  readonly adapterBuild?: string;
}

export interface MaterializedV2BlenderEnvironment {
  readonly pin: BlenderV2EnvironmentEnvelope["pin"];
  readonly stagePackId: string;
  readonly stage: BlenderStagePreset;
  /** Ready-to-render Cycles scene document. */
  readonly scene: BlenderSceneDocument;
  /** The validated slot overrides supplied by the caller. */
  readonly slotOverrides: Readonly<Record<string, unknown>>;
}

const SIMPLE_BUILD = /^v?(\d+(?:\.\d+)*)$/;

function compareSimpleBuild(left: string, right: string): number | null {
  const a = SIMPLE_BUILD.exec(left.trim());
  const b = SIMPLE_BUILD.exec(right.trim());
  if (a === null || b === null) return null;
  const leftParts = a[1]!.split(".").map((part) => Number.parseInt(part, 10));
  const rightParts = b[1]!.split(".").map((part) => Number.parseInt(part, 10));
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const l = leftParts[index] ?? 0;
    const r = rightParts[index] ?? 0;
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
}

function parseNumberList(value: unknown, label: string): readonly number[] {
  if (Array.isArray(value)) {
    return value.map((entry, index) => {
      if (typeof entry !== "number" || !Number.isFinite(entry)) {
        invalidInput(`${label}[${index}] must be a finite number`);
      }
      return entry;
    });
  }
  if (typeof value !== "string") {
    invalidInput(`${label} must be a comma-separated number list or number[]`);
  }
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) invalidInput(`${label} must contain at least one number`);
  return parts.map((part, index) => {
    const parsed = Number(part);
    if (!Number.isFinite(parsed)) invalidInput(`${label}[${index}] is not a number`);
    return parsed;
  });
}

function translateSlotValue(name: string, value: unknown): unknown {
  if (name === "values") return parseNumberList(value, 'slot "values"');
  return value;
}

function validateV2SlotOverride(slot: BlenderV2ParameterSlot, value: unknown): unknown {
  const label = `slot ${JSON.stringify(slot.name)}`;
  switch (slot.type) {
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        invalidInput(`${label} must be a finite number`);
      }
      if (slot.min !== undefined && value < slot.min)
        invalidInput(`${label} must be >= ${slot.min}`);
      if (slot.max !== undefined && value > slot.max)
        invalidInput(`${label} must be <= ${slot.max}`);
      return value;
    }
    case "boolean": {
      if (typeof value !== "boolean") invalidInput(`${label} must be a boolean`);
      return value;
    }
    case "enum": {
      if (typeof value !== "string") invalidInput(`${label} must be a string`);
      if (slot.enum !== undefined && !slot.enum.includes(value)) {
        invalidInput(`${label} must be one of ${slot.enum.join(", ")}`);
      }
      return value;
    }
    case "color": {
      if (typeof value !== "string" || !HEX_COLOR_PATTERN.test(value)) {
        invalidInput(`${label} must be a #rgb or #rrggbb colour`);
      }
      return value;
    }
    case "string": {
      if (typeof value !== "string") invalidInput(`${label} must be a string`);
      return translateSlotValue(slot.name, value);
    }
    default:
      return value;
  }
}

/**
 * CLOSURE-S1 — consume a real V2 `environment` package.
 *
 * Checks `requires.adapterId === "renderer-blender"` and, when declared, the
 * `minAdapterBuild` against the host build. Slot overrides are validated against
 * the package's declared slots fail-closed, defaults are resolved, and the
 * result is a ready-to-render `BlenderSceneDocument` (including
 * `transparentBackground`, `cameraPreset`, `focalLengthMm`, `fStop`, etc.).
 *
 * @throws {BlenderRendererError} `BLENDER_INVALID_INPUT` for an incompatible
 *   adapter, an unknown slot or an invalid slot value.
 */
export function materializeV2BlenderEnvironment(
  envelope: BlenderV2EnvironmentEnvelope,
  paramOverrides: Readonly<Record<string, unknown>> = {},
  hostCompatibility: BlenderV2HostCompatibility = {},
): MaterializedV2BlenderEnvironment {
  if (!isRecord(envelope) || !isRecord(envelope.payload)) {
    invalidInput("V2 environment envelope must carry a payload object");
  }
  const payload = envelope.payload;
  if (envelope.kind !== "environment" || payload.kind !== "environment") {
    invalidInput(`V2 package ${JSON.stringify(envelope.pin?.id)} is not an environment package`);
  }
  const requires = payload.requires;
  if (requires.adapterId !== "renderer-blender") {
    invalidInput(
      `environment ${JSON.stringify(envelope.pin.id)} requires adapter ${JSON.stringify(requires.adapterId)}, not renderer-blender`,
    );
  }
  if (requires.minAdapterBuild !== undefined) {
    if (hostCompatibility.adapterBuild === undefined) {
      invalidInput(
        `host does not declare an adapter build; cannot satisfy minAdapterBuild ${JSON.stringify(requires.minAdapterBuild)}`,
      );
    }
    const comparison = compareSimpleBuild(hostCompatibility.adapterBuild, requires.minAdapterBuild);
    if (comparison === null) {
      invalidInput(
        `cannot compare host adapter build ${JSON.stringify(hostCompatibility.adapterBuild)} with minAdapterBuild ${JSON.stringify(requires.minAdapterBuild)}`,
      );
    }
    if (comparison < 0) {
      invalidInput(
        `host adapter build ${JSON.stringify(hostCompatibility.adapterBuild)} is older than required minAdapterBuild ${JSON.stringify(requires.minAdapterBuild)}`,
      );
    }
  }

  const content = payload.content;
  if (!isRecord(content) || content.kind !== "environment" || content.engine !== "blender") {
    invalidInput("V2 environment payload content must be a Blender environment block");
  }
  const pack = getBlenderStagePack(content.stagePackId);
  if (pack === null) {
    invalidInput(
      `unknown Blender stage pack ${JSON.stringify(content.stagePackId)}; expected one of ${BLENDER_STAGE_PACK_IDS.join(", ")}`,
    );
  }

  if (!isRecord(paramOverrides)) {
    invalidInput("environment overrides must be a plain object of slot values");
  }
  const parameters = payload.parameters ?? [];
  const slotsByName = new Map(parameters.map((slot) => [slot.name, slot]));
  const resolved: Record<string, unknown> = {};

  for (const slot of parameters) {
    if (slot.defaultValue !== undefined) {
      resolved[slot.name] = translateSlotValue(slot.name, slot.defaultValue);
    } else if (slot.required === true && paramOverrides[slot.name] === undefined) {
      invalidInput(`required slot ${JSON.stringify(slot.name)} is missing`);
    }
  }
  for (const [name, value] of Object.entries(paramOverrides)) {
    const slot = slotsByName.get(name);
    if (slot === undefined) {
      invalidInput(
        `unknown slot ${JSON.stringify(name)} for pack ${JSON.stringify(pack.id)}; declared slots are ${parameters
          .map((entry) => entry.name)
          .join(", ")}`,
      );
    }
    resolved[name] = validateV2SlotOverride(slot, value);
  }

  const declaredSlotKeys = new Set(pack.slots.map((slot) => slot.key as string));
  for (const name of Object.keys(resolved)) {
    if (!declaredSlotKeys.has(name)) {
      invalidInput(
        `slot ${JSON.stringify(name)} is declared by the package but not supported by stage ${JSON.stringify(pack.stage)}`,
      );
    }
  }

  const scene = materializeBlenderStageRequest(pack.id, resolved);
  const samples =
    typeof content.defaultSamples === "number" && Number.isInteger(content.defaultSamples)
      ? content.defaultSamples
      : scene.renderSettings.samples;
  const withSamples: BlenderSceneDocument = {
    ...scene,
    renderSettings: { ...scene.renderSettings, samples },
  };

  return Object.freeze({
    pin: envelope.pin,
    stagePackId: pack.id,
    stage: pack.stage,
    scene: withSamples,
    slotOverrides: Object.freeze({ ...paramOverrides }),
  });
}
