import { VCG_COMPONENT_VERSION } from "../frame-component/vcg-components.js";
import {
  StylePackValidationError,
  type StylePackCapabilityPreset,
  type StylePackManifest,
  type StylePackPalette,
  type StylePackTemplate,
  type StylePackTemplateValues,
} from "./contract.js";
import { assertValidStylePackManifest } from "./validation.js";

export interface StylePackTemplateOptions {
  readonly template?: StylePackTemplate;
  readonly values?: StylePackTemplateValues;
  readonly palette?: Partial<StylePackPalette>;
  readonly logoAssetHash?: string;
  readonly fontAssetHash?: string;
}

export interface StylePackTemplateSlot {
  readonly id: keyof StylePackTemplateValues;
  readonly label: string;
  readonly kind: "text";
  readonly defaultValue: string;
}

const KINETIC_TYPE = "vcg.type.kinetic";
const COPY_KEYS = ["headline", "subhead"] as const;

export function listStylePackTemplateSlots(
  pack: StylePackManifest,
  template?: StylePackTemplate,
): readonly StylePackTemplateSlot[] {
  const type = pack.starterCapabilities.find((preset) => preset.capabilityId === KINETIC_TYPE);
  if (!type && !template) return [];
  return COPY_KEYS.map((id) => {
    const value = type?.params[id];
    const fallback = typeof value === "string" ? value : id === "headline" ? pack.title : "";
    return {
      id,
      label: id === "headline" ? "Headline" : "Subhead",
      kind: "text",
      defaultValue: (template && pack.templateCopy?.[template]?.[id]) ?? fallback,
    };
  });
}

function invalid(path: string, message: string): never {
  throw new StylePackValidationError([{ path, code: "STYLE_PACK_INVALID_FIELD", message }]);
}

// A palette override follows the authored swatch into rendered parameters. Custom
// illustration colors, transparent backgrounds and strings used as copy stay intact.
function applyPalette(
  params: Readonly<Record<string, unknown>>,
  source: StylePackPalette,
  overrides: Partial<StylePackPalette>,
): Record<string, unknown> {
  const result = { ...params };
  if (Object.keys(overrides).length === 0) return result;
  // Charts store each series' authored swatch alongside its label and values.
  if (Array.isArray(params["series"])) {
    result["series"] = params["series"].map((series: unknown) =>
      typeof series === "object" && series !== null && !Array.isArray(series)
        ? applyPalette(series as Record<string, unknown>, source, overrides)
        : series,
    );
  }
  for (const [key, value] of Object.entries(params)) {
    if (typeof value !== "string" || !/^(?:background|color|\w+(?:Color|Fill))$/.test(key))
      continue;
    const roles = (Object.keys(source) as (keyof StylePackPalette)[]).filter(
      (role) => source[role].toLowerCase() === value.toLowerCase(),
    );
    const preferred = key === "color" ? "text" : key.replace(/Color$/, "");
    const role = roles.find((match) => match === preferred) ?? roles[0];
    if (role && overrides[role] !== undefined) result[key] = overrides[role];
  }
  return result;
}

function bookend(
  template: StylePackTemplate,
  palette: StylePackPalette,
  copy: StylePackTemplateValues,
): StylePackCapabilityPreset[] {
  const intro = template === "intro";
  const title: StylePackCapabilityPreset = {
    capabilityId: KINETIC_TYPE,
    version: VCG_COMPONENT_VERSION,
    params: {
      ...copy,
      x: intro ? 64 : 0,
      y: intro ? 460 : 0,
      width: intro ? 1152 : 1280,
      height: intro ? 220 : 720,
      zIndex: 2,
      splitUnit: intro ? "word" : "line",
      revealFrames: intro ? 16 : 8,
      staggerFrames: intro ? 2 : 0,
      align: intro ? "left" : "center",
      fontSize: intro ? 56 : 48,
      background: intro ? "transparent" : palette.background,
      color: palette.text,
      accentColor: palette.accent,
    },
  };
  if (!intro) return [title];
  return [
    {
      capabilityId: "vcg.vector.path-morph",
      version: VCG_COMPONENT_VERSION,
      params: {
        x: 0,
        y: 0,
        width: 1280,
        height: 720,
        zIndex: 1,
        fromShape: "circle",
        toShape: "diamond",
        fromFill: palette.primary,
        toFill: palette.secondary,
        strokeColor: palette.accent,
        strokeWidth: 3,
        background: palette.background,
        morphFrames: 30,
      },
    },
    title,
  ];
}

/** Instantiate one shot. The workbench scales these reference coordinates to its composition. */
export function instantiateStylePack(
  pack: StylePackManifest,
  options: StylePackTemplateOptions = {},
): readonly StylePackCapabilityPreset[] {
  const { template, values = {}, palette = {} } = options;
  if (!values || typeof values !== "object" || Array.isArray(values)) {
    invalid("$.values", "Expected a template copy object");
  }
  if (!palette || typeof palette !== "object" || Array.isArray(palette)) {
    invalid("$.palette", "Expected a palette override object");
  }
  if (template !== undefined && template !== "intro" && template !== "outro") {
    invalid("$.template", "Unknown Style Pack template");
  }
  const slots = listStylePackTemplateSlots(pack, template);
  for (const [key, value] of Object.entries(values)) {
    if (!slots.some((slot) => slot.id === key) || typeof value !== "string") {
      invalid("$.values." + key, "Expected text for a declared template slot");
    }
  }

  const colors = { ...pack.palette, ...palette };
  let presets: readonly StylePackCapabilityPreset[];
  if (template) {
    const copy = Object.fromEntries(
      slots.map((slot) => [slot.id, values[slot.id] ?? slot.defaultValue]),
    );
    presets = bookend(template, colors, copy);
  } else {
    presets = pack.starterCapabilities.map((preset) => {
      const params = applyPalette(preset.params, pack.palette, palette);
      if (preset.capabilityId === KINETIC_TYPE) Object.assign(params, values);
      return { ...preset, params };
    });
  }
  if (options.logoAssetHash !== undefined || options.fontAssetHash !== undefined) {
    if (!presets.some((preset) => preset.capabilityId === KINETIC_TYPE)) {
      invalid("$.template", "This layout has no branded title layer");
    }
    presets = presets.map((preset) =>
      preset.capabilityId !== KINETIC_TYPE
        ? preset
        : {
            ...preset,
            params: {
              ...preset.params,
              ...(options.logoAssetHash !== undefined
                ? { logoAssetHash: options.logoAssetHash }
                : {}),
              ...(options.fontAssetHash !== undefined
                ? { fontAssetHash: options.fontAssetHash }
                : {}),
            },
          },
    );
  }
  return assertValidStylePackManifest({ ...pack, palette: colors, starterCapabilities: presets })
    .starterCapabilities;
}
