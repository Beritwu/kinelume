// ACR-PACK-SCHEMA-002 — pure-data Style Pack & UI parameter control contracts.
//
// Authority:
//   - docs/construction/architecture-changes/ACR-PACK-SCHEMA-002.md §6
//   - docs/research/style-intelligence/11-mcp-app-product-spec-and-style-pack-bridge-2026-11-15.md §5
//
// Every field is closed, serializable pure data (`I-1`, `I-2`). Executable code
// fields (`code`, `script`, `src`, `body`, `html`, `source`, `module`, `bundle`,
// `handler`, `eval`, `function`) and external network URLs (`I-6`) are rejected
// fail-closed by `validateStylePackManifest`.

/** Supported Style Pack distribution tiers (`11` §5.1). */
export const STYLE_PACK_TIERS = ["community", "pro"] as const;
export type StylePackTier = (typeof STYLE_PACK_TIERS)[number];

/** Closed vocabulary of UI parameter control widgets (`11` §4 F3). */
export const STYLE_PACK_CONTROL_KINDS = ["slider", "select", "color", "toggle", "text"] as const;
export type StylePackControlKind = (typeof STYLE_PACK_CONTROL_KINDS)[number];

/** Closed vocabulary of pacing profiles. */
export const STYLE_PACK_TEMPOS = ["measured", "editorial", "snappy", "cinematic"] as const;
export type StylePackTempo = (typeof STYLE_PACK_TEMPOS)[number];

/** Hex color palette tokens (`#rrggbb`) carried by a Style Pack. */
export interface StylePackPalette {
  readonly background: string;
  readonly surface: string;
  readonly primary: string;
  readonly secondary: string;
  readonly accent: string;
  readonly text: string;
}

/** Typography role tokens carried by a Style Pack (pure font-role identifiers). */
export interface StylePackTypography {
  readonly headingFamily: string;
  readonly bodyFamily: string;
  readonly monoFamily: string;
  readonly tabularNums: boolean;
}

/** Motion pacing tokens carried by a Style Pack. */
export interface StylePackMotionProfile {
  readonly tempo: StylePackTempo;
  readonly defaultEasing: "linear" | "ease-in" | "ease-out" | "ease-in-out";
  readonly recommendedFps: 24 | 30 | 60;
}

/** A bounded UI parameter control descriptor rendered by the Director Inspector. */
export interface StylePackControlDescriptor {
  readonly id: string;
  readonly label: string;
  readonly kind: StylePackControlKind;
  readonly capabilityId: string;
  readonly paramName: string;
  readonly defaultValue: number | string | boolean;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly options?: readonly string[];
}

/** One pure-data starter capability invocation materialized when applying a Style Pack. */
export interface StylePackCapabilityPreset {
  readonly capabilityId: string;
  readonly version: string;
  readonly params: Readonly<Record<string, unknown>>;
}

/** Optional bookends use native visual components at the shot's own duration. */
export type StylePackTemplate = "intro" | "outro";
export interface StylePackTemplateValues {
  readonly headline?: string;
  readonly subhead?: string;
}

/** Complete pure-data Style Pack manifest (`ACR-PACK-SCHEMA-002`). */
export interface StylePackManifest {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly summary: string;
  readonly tier: StylePackTier;
  readonly tags: readonly string[];
  readonly palette: StylePackPalette;
  readonly typography: StylePackTypography;
  readonly motionProfile: StylePackMotionProfile;
  readonly recommendedCapabilities: readonly string[];
  readonly controls: readonly StylePackControlDescriptor[];
  readonly templateCopy?: Partial<Record<StylePackTemplate, StylePackTemplateValues>>;
  readonly starterCapabilities: readonly StylePackCapabilityPreset[];
  /** Pre-certified preview frame CAS hashes (`sha256:<64-hex>`, never URLs or raw bytes). */
  readonly previewFrames: readonly string[];
}

/** Validation issue codes for {@link validateStylePackManifest}. */
export const STYLE_PACK_ERROR_CODES = [
  "STYLE_PACK_NOT_OBJECT",
  "STYLE_PACK_UNKNOWN_FIELD",
  "STYLE_PACK_CODE_FIELD_FORBIDDEN",
  "STYLE_PACK_EXTERNAL_REFERENCE_FORBIDDEN",
  "STYLE_PACK_INVALID_ID",
  "STYLE_PACK_INVALID_FIELD",
  "STYLE_PACK_INVALID_COLOR",
  "STYLE_PACK_INVALID_HASH",
  "STYLE_PACK_CONTROL_OUT_OF_RANGE",
  "STYLE_PACK_NOT_INSTALLED",
] as const;
export type StylePackErrorCode = (typeof STYLE_PACK_ERROR_CODES)[number];

/** One structured validation issue on a {@link StylePackManifest}. */
export interface StylePackValidationIssue {
  readonly path: string;
  readonly code: StylePackErrorCode;
  readonly message: string;
}

/** Result of {@link validateStylePackManifest}. */
export interface StylePackValidationResult {
  readonly valid: boolean;
  readonly issues: readonly StylePackValidationIssue[];
}

/** Thrown by `assertValidStylePackManifest` when a manifest violates the contract. */
export class StylePackValidationError extends Error {
  readonly code: StylePackErrorCode;
  readonly issues: readonly StylePackValidationIssue[];

  constructor(issues: readonly StylePackValidationIssue[]) {
    const first = issues[0];
    super(
      first !== undefined
        ? `${first.code} at ${first.path}: ${first.message}`
        : "StylePackManifest validation failed",
    );
    this.name = "StylePackValidationError";
    this.code = first?.code ?? "STYLE_PACK_INVALID_FIELD";
    this.issues = Object.freeze([...issues]);
  }
}

/** Graceful availability resolution when a project references an uninstalled Pro pack (`11` §5.4). */
export type StylePackAvailability =
  | {
      readonly status: "available";
      readonly pack: StylePackManifest;
    }
  | {
      readonly status: "missing-pack";
      readonly packId: string;
      readonly diagnosticCode: "STYLE_PACK_NOT_INSTALLED";
      readonly message: string;
      readonly fallbackPalette: StylePackPalette;
    };
