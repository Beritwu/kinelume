// M5-01 — native procedural art algorithm contracts (`RA-21`).
//
// The three native art algorithms (`vcg.art.cel-anime`, `vcg.art.art-deco`,
// `vcg.art.ukiyo-e`) are reusable HOST code. Everything that makes one render
// differ from another — palette, motif, counts, tempo, copy — lives in pure
// scene data validated here. The schema is CLOSED: unknown keys are rejected at
// every object level (top level and every palette) with an exact JSON path, so a
// misspelled or unexecuted field can never be silently accepted.
//
// Renderer-free and dependency-free (`ARCHITECTURE.md` §9): `@motion/core` imports
// no concrete renderer package, and this module defines no rendering logic.

/** The three native procedural art algorithms (`RA-21`). */
export const ART_STYLE_ALGORITHM_IDS = [
  "vcg.art.cel-anime",
  "vcg.art.art-deco",
  "vcg.art.ukiyo-e",
] as const;

/** One member of {@link ART_STYLE_ALGORITHM_IDS}. */
export type ArtStyleAlgorithmId = (typeof ART_STYLE_ALGORITHM_IDS)[number];

/** Closed `vcg.art.cel-anime` particle motif vocabulary. */
export const ART_CEL_ANIME_MOTIFS = ["sakura", "speedlines", "steam"] as const;
export type ArtCelAnimeMotif = (typeof ART_CEL_ANIME_MOTIFS)[number];

/** Human-readable labels for the algorithms (copy only, no rendering). */
export const ART_STYLE_ALGORITHM_LABELS: Readonly<Record<ArtStyleAlgorithmId, string>> =
  Object.freeze({
    "vcg.art.cel-anime": "80s Cel Anime",
    "vcg.art.art-deco": "Art Deco",
    "vcg.art.ukiyo-e": "Ukiyo-e Woodblock",
  });

/* ------------------------------------------------------------- pure-data types */

/** Six-tone 80s cel-animation palette (every entry a canonical hex color). */
export interface ArtCelAnimePalette {
  readonly skyTop: string;
  readonly skyBottom: string;
  readonly ink: string;
  readonly accent: string;
  readonly highlight: string;
  readonly shadow: string;
}

/** Five-tone Art Deco palette (backdrop + metallic gold/brass + accent + ink). */
export interface ArtDecoPalette {
  readonly backdrop: string;
  readonly gold: string;
  readonly brass: string;
  readonly accent: string;
  readonly ink: string;
}

/** Seven-tone ukiyo-e woodblock palette (washi paper through vermilion + ink). */
export interface UkiyoEPalette {
  readonly paper: string;
  readonly indigo: string;
  readonly prussian: string;
  readonly foam: string;
  readonly sun: string;
  readonly vermilion: string;
  readonly ink: string;
}

/** Strict pure-data parameters for `vcg.art.cel-anime`. */
export interface ArtCelAnimeStyleData {
  readonly title: string;
  readonly subtitle?: string;
  readonly palette: ArtCelAnimePalette;
  readonly motif: ArtCelAnimeMotif;
  /** Integer particle/speed-line/steam count in `[4, 96]`. */
  readonly particleCount: number;
  /** Animation tempo multiplier in `[0.25, 3]`. */
  readonly tempo: number;
  /** Film halation strength in `[0, 1]`. */
  readonly halationIntensity: number;
}

/** Strict pure-data parameters for `vcg.art.art-deco`. */
export interface ArtDecoStyleData {
  readonly title: string;
  readonly subtitle?: string;
  readonly palette: ArtDecoPalette;
  /** Integer sunburst ray count in `[6, 64]`. */
  readonly rayCount: number;
  /** Integer stepped arch layer count in `[2, 7]`. */
  readonly archLayers: number;
  /** Animated diagonal sheen speed in `[0, 4]`. */
  readonly sheenSpeed: number;
  /** Animation tempo multiplier in `[0.25, 3]`. */
  readonly tempo: number;
}

/** Strict pure-data parameters for `vcg.art.ukiyo-e`. */
export interface UkiyoEStyleData {
  readonly title: string;
  readonly subtitle?: string;
  /** Vermilion hanko seal text (1..8 characters). */
  readonly hankoText: string;
  readonly palette: UkiyoEPalette;
  /** Integer layered wave count in `[2, 7]`. */
  readonly waveLayers: number;
  /** Sun/moon elevation in degrees above the horizon, `[5, 85]`. */
  readonly sunElevation: number;
  /** Animation tempo multiplier in `[0.25, 3]`. */
  readonly tempo: number;
  /** Washi paper grain strength in `[0, 1]`. */
  readonly paperGrain: number;
}

/** Pure-data parameters keyed by algorithm id. */
export interface ArtStyleDataById {
  readonly "vcg.art.cel-anime": ArtCelAnimeStyleData;
  readonly "vcg.art.art-deco": ArtDecoStyleData;
  readonly "vcg.art.ukiyo-e": UkiyoEStyleData;
}

/** Closed parameter-domain bounds shared with the descriptor registry. */
export const ART_STYLE_BOUNDS = Object.freeze({
  titleMaxLength: 240,
  subtitleMaxLength: 400,
  hankoTextMaxLength: 8,
  particleCount: Object.freeze({ minimum: 4, maximum: 96 }),
  rayCount: Object.freeze({ minimum: 6, maximum: 64 }),
  archLayers: Object.freeze({ minimum: 2, maximum: 7 }),
  waveLayers: Object.freeze({ minimum: 2, maximum: 7 }),
  tempo: Object.freeze({ minimum: 0.25, maximum: 3 }),
  halationIntensity: Object.freeze({ minimum: 0, maximum: 1 }),
  sheenSpeed: Object.freeze({ minimum: 0, maximum: 4 }),
  sunElevation: Object.freeze({ minimum: 5, maximum: 85 }),
  paperGrain: Object.freeze({ minimum: 0, maximum: 1 }),
});

/* --------------------------------------------------------------- validation */

/** Fail-closed issue codes emitted by the art style validator. */
export const ART_STYLE_ISSUE_CODES = [
  "ART_STYLE_UNKNOWN_ALGORITHM",
  "ART_STYLE_UNKNOWN_KEY",
  "ART_STYLE_MISSING",
  "ART_STYLE_TYPE",
  "ART_STYLE_RANGE",
  "ART_STYLE_ENUM",
  "ART_STYLE_COLOR",
  "ART_STYLE_TEXT",
] as const;
export type ArtStyleIssueCode = (typeof ART_STYLE_ISSUE_CODES)[number];

/** One structured art-style validation issue with an exact JSON path. */
export interface ArtStyleIssue {
  readonly path: string;
  readonly code: ArtStyleIssueCode;
  readonly message: string;
}

/** Result of validating one art-style parameter object. */
export interface ArtStyleValidationResult {
  readonly valid: boolean;
  readonly issues: readonly ArtStyleIssue[];
}

const CEL_ANIME_KEYS: ReadonlySet<string> = new Set([
  "title",
  "subtitle",
  "palette",
  "motif",
  "particleCount",
  "tempo",
  "halationIntensity",
]);

const CEL_ANIME_PALETTE_KEYS: ReadonlySet<string> = new Set([
  "skyTop",
  "skyBottom",
  "ink",
  "accent",
  "highlight",
  "shadow",
]);

const ART_DECO_KEYS: ReadonlySet<string> = new Set([
  "title",
  "subtitle",
  "palette",
  "rayCount",
  "archLayers",
  "sheenSpeed",
  "tempo",
]);

const ART_DECO_PALETTE_KEYS: ReadonlySet<string> = new Set([
  "backdrop",
  "gold",
  "brass",
  "accent",
  "ink",
]);

const UKIYO_E_KEYS: ReadonlySet<string> = new Set([
  "title",
  "subtitle",
  "hankoText",
  "palette",
  "waveLayers",
  "sunElevation",
  "tempo",
  "paperGrain",
]);

const UKIYO_E_PALETTE_KEYS: ReadonlySet<string> = new Set([
  "paper",
  "indigo",
  "prussian",
  "foam",
  "sun",
  "vermilion",
  "ink",
]);

const PALETTE_KEYS_BY_ALGORITHM: Readonly<Record<ArtStyleAlgorithmId, ReadonlySet<string>>> =
  Object.freeze({
    "vcg.art.cel-anime": CEL_ANIME_PALETTE_KEYS,
    "vcg.art.art-deco": ART_DECO_PALETTE_KEYS,
    "vcg.art.ukiyo-e": UKIYO_E_PALETTE_KEYS,
  });

const SAFE_HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const UNSAFE_TEXT =
  /<[a-z!/]|<\/|javascript:|vbscript:|data:|https?:\/\/|on[a-z]+\s*=|=>|\brequire\s*\(|\bfunction\s*\(/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Runtime membership test for {@link ArtStyleAlgorithmId}. */
export function isArtStyleAlgorithmId(value: unknown): value is ArtStyleAlgorithmId {
  return (
    typeof value === "string" && (ART_STYLE_ALGORITHM_IDS as readonly string[]).includes(value)
  );
}

function joinPath(base: string, key: string): string {
  return base.length === 0 ? key : `${base}.${key}`;
}

function push(
  issues: ArtStyleIssue[],
  path: string,
  code: ArtStyleIssueCode,
  message: string,
): void {
  issues.push({ path, code, message });
}

function rejectUnknownKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  basePath: string,
  typeName: string,
  issues: ArtStyleIssue[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      push(
        issues,
        joinPath(basePath, key),
        "ART_STYLE_UNKNOWN_KEY",
        `${joinPath(basePath, key)} is not a declared ${typeName} field`,
      );
    }
  }
}

function checkText(
  record: Record<string, unknown>,
  key: string,
  maxLength: number,
  required: boolean,
  basePath: string,
  issues: ArtStyleIssue[],
): void {
  const path = joinPath(basePath, key);
  const value = record[key];
  if (value === undefined) {
    if (required) {
      push(issues, path, "ART_STYLE_MISSING", `${path} is required`);
    }
    return;
  }
  if (typeof value !== "string") {
    push(issues, path, "ART_STYLE_TYPE", `${path} must be a string`);
    return;
  }
  if (required && value.trim().length === 0) {
    push(issues, path, "ART_STYLE_TEXT", `${path} must be a non-empty string`);
    return;
  }
  if (value.length > maxLength) {
    push(issues, path, "ART_STYLE_TEXT", `${path} length ${value.length} exceeds cap ${maxLength}`);
  }
  if (UNSAFE_TEXT.test(value)) {
    push(
      issues,
      path,
      "ART_STYLE_TEXT",
      `${path} must not contain URLs, HTML, or executable script tokens`,
    );
  }
}

function checkColor(
  record: Record<string, unknown>,
  key: string,
  basePath: string,
  issues: ArtStyleIssue[],
): void {
  const path = joinPath(basePath, key);
  const value = record[key];
  if (value === undefined) {
    push(issues, path, "ART_STYLE_MISSING", `${path} is required`);
    return;
  }
  if (typeof value !== "string" || !SAFE_HEX_COLOR.test(value)) {
    push(
      issues,
      path,
      "ART_STYLE_COLOR",
      `${path} must be a canonical hex color (#RGB or #RRGGBB)`,
    );
  }
}

function checkNumber(
  record: Record<string, unknown>,
  key: string,
  bounds: { readonly minimum: number; readonly maximum: number },
  integer: boolean,
  basePath: string,
  issues: ArtStyleIssue[],
): void {
  const path = joinPath(basePath, key);
  const value = record[key];
  if (value === undefined) {
    push(issues, path, "ART_STYLE_MISSING", `${path} is required`);
    return;
  }
  if (!isFiniteNumber(value)) {
    push(issues, path, "ART_STYLE_TYPE", `${path} must be a finite number`);
    return;
  }
  if (integer && !Number.isInteger(value)) {
    push(issues, path, "ART_STYLE_TYPE", `${path} must be an integer`);
    return;
  }
  if (value < bounds.minimum || value > bounds.maximum) {
    push(
      issues,
      path,
      "ART_STYLE_RANGE",
      `${path} must be within [${bounds.minimum}, ${bounds.maximum}], got ${value}`,
    );
  }
}

function checkMotif(record: Record<string, unknown>, issues: ArtStyleIssue[]): void {
  const value = record["motif"];
  if (value === undefined) {
    push(issues, "motif", "ART_STYLE_MISSING", "motif is required");
    return;
  }
  if (typeof value !== "string" || !(ART_CEL_ANIME_MOTIFS as readonly string[]).includes(value)) {
    push(
      issues,
      "motif",
      "ART_STYLE_ENUM",
      `motif must be one of ${ART_CEL_ANIME_MOTIFS.map((m) => JSON.stringify(m)).join(" | ")}`,
    );
  }
}

function checkPaletteInto(
  algorithmId: ArtStyleAlgorithmId,
  palette: unknown,
  basePath: string,
  issues: ArtStyleIssue[],
): void {
  if (palette === undefined) {
    push(issues, basePath, "ART_STYLE_MISSING", `${basePath} is required`);
    return;
  }
  if (!isRecord(palette)) {
    push(issues, basePath, "ART_STYLE_TYPE", `${basePath} must be an object`);
    return;
  }
  const keys = PALETTE_KEYS_BY_ALGORITHM[algorithmId];
  rejectUnknownKeys(palette, keys, basePath, `${algorithmId} palette`, issues);
  for (const key of keys) {
    checkColor(palette, key, basePath, issues);
  }
}

function validateCelAnime(data: Record<string, unknown>, issues: ArtStyleIssue[]): void {
  rejectUnknownKeys(data, CEL_ANIME_KEYS, "", "vcg.art.cel-anime", issues);
  checkText(data, "title", ART_STYLE_BOUNDS.titleMaxLength, true, "", issues);
  checkText(data, "subtitle", ART_STYLE_BOUNDS.subtitleMaxLength, false, "", issues);
  checkPaletteInto("vcg.art.cel-anime", data["palette"], "palette", issues);
  checkMotif(data, issues);
  checkNumber(data, "particleCount", ART_STYLE_BOUNDS.particleCount, true, "", issues);
  checkNumber(data, "tempo", ART_STYLE_BOUNDS.tempo, false, "", issues);
  checkNumber(data, "halationIntensity", ART_STYLE_BOUNDS.halationIntensity, false, "", issues);
}

function validateArtDeco(data: Record<string, unknown>, issues: ArtStyleIssue[]): void {
  rejectUnknownKeys(data, ART_DECO_KEYS, "", "vcg.art.art-deco", issues);
  checkText(data, "title", ART_STYLE_BOUNDS.titleMaxLength, true, "", issues);
  checkText(data, "subtitle", ART_STYLE_BOUNDS.subtitleMaxLength, false, "", issues);
  checkPaletteInto("vcg.art.art-deco", data["palette"], "palette", issues);
  checkNumber(data, "rayCount", ART_STYLE_BOUNDS.rayCount, true, "", issues);
  checkNumber(data, "archLayers", ART_STYLE_BOUNDS.archLayers, true, "", issues);
  checkNumber(data, "sheenSpeed", ART_STYLE_BOUNDS.sheenSpeed, false, "", issues);
  checkNumber(data, "tempo", ART_STYLE_BOUNDS.tempo, false, "", issues);
}

function validateUkiyoE(data: Record<string, unknown>, issues: ArtStyleIssue[]): void {
  rejectUnknownKeys(data, UKIYO_E_KEYS, "", "vcg.art.ukiyo-e", issues);
  checkText(data, "title", ART_STYLE_BOUNDS.titleMaxLength, true, "", issues);
  checkText(data, "subtitle", ART_STYLE_BOUNDS.subtitleMaxLength, false, "", issues);
  checkText(data, "hankoText", ART_STYLE_BOUNDS.hankoTextMaxLength, true, "", issues);
  checkPaletteInto("vcg.art.ukiyo-e", data["palette"], "palette", issues);
  checkNumber(data, "waveLayers", ART_STYLE_BOUNDS.waveLayers, true, "", issues);
  checkNumber(data, "sunElevation", ART_STYLE_BOUNDS.sunElevation, false, "", issues);
  checkNumber(data, "tempo", ART_STYLE_BOUNDS.tempo, false, "", issues);
  checkNumber(data, "paperGrain", ART_STYLE_BOUNDS.paperGrain, false, "", issues);
}

/**
 * Validate one algorithm's complete pure-data parameter object fail-closed.
 *
 * Rejects an unknown algorithm, a non-object payload, and any unknown key at
 * the top level or inside the palette.
 */
export function validateArtStyleParams(
  algorithmId: unknown,
  data: unknown,
): ArtStyleValidationResult {
  const issues: ArtStyleIssue[] = [];
  if (!isArtStyleAlgorithmId(algorithmId)) {
    return {
      valid: false,
      issues: Object.freeze([
        {
          path: "algorithm",
          code: "ART_STYLE_UNKNOWN_ALGORITHM",
          message: `${JSON.stringify(algorithmId)} is not a registered art style algorithm`,
        },
      ]),
    };
  }
  if (!isRecord(data)) {
    return {
      valid: false,
      issues: Object.freeze([
        { path: "", code: "ART_STYLE_TYPE", message: "art style parameters must be an object" },
      ]),
    };
  }
  switch (algorithmId) {
    case "vcg.art.cel-anime":
      validateCelAnime(data, issues);
      break;
    case "vcg.art.art-deco":
      validateArtDeco(data, issues);
      break;
    case "vcg.art.ukiyo-e":
      validateUkiyoE(data, issues);
      break;
  }
  return { valid: issues.length === 0, issues: Object.freeze(issues) };
}

/**
 * Validate only one algorithm's palette fail-closed.
 *
 * Used by the `vcg.*` descriptor registry so a host validates the nested palette
 * with the single authoritative schema while the component-level scalar schema
 * handles the flat fields.
 */
export function validateArtPalette(
  algorithmId: unknown,
  palette: unknown,
  basePath = "palette",
): ArtStyleValidationResult {
  if (!isArtStyleAlgorithmId(algorithmId)) {
    return {
      valid: false,
      issues: Object.freeze([
        {
          path: "algorithm",
          code: "ART_STYLE_UNKNOWN_ALGORITHM",
          message: `${JSON.stringify(algorithmId)} is not a registered art style algorithm`,
        },
      ]),
    };
  }
  const issues: ArtStyleIssue[] = [];
  checkPaletteInto(algorithmId, palette, basePath, issues);
  return { valid: issues.length === 0, issues: Object.freeze(issues) };
}

/** Fail-closed assertion wrapper returning typed pure-data parameters. */
export function assertArtStyleParams<Id extends ArtStyleAlgorithmId>(
  algorithmId: Id,
  data: unknown,
): ArtStyleDataById[Id] {
  const result = validateArtStyleParams(algorithmId, data);
  if (!result.valid) {
    const detail = result.issues.map((issue) => `${issue.path} (${issue.code}): ${issue.message}`);
    throw new Error(`ART_STYLE_PARAM_INVALID [${algorithmId}]: ${detail.join("; ")}`);
  }
  return data as ArtStyleDataById[Id];
}
