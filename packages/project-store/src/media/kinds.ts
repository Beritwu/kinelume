// FP28-asset-schema-media-cas — extended Asset kind taxonomy (ACR-FACTORY-FP28-001
// §6.1; node document §6 item 1).
//
// The B' Asset entity's `kind` was a closed set of seven media kinds
// (packages/protocol/schema/asset.schema.json). This node extends it ADDITIVELY
// with four kinds the research recorded as unexpressible (MF002-17): `texture`,
// `brand`, `reference` and `data`. The set stays closed and typed — an unknown
// kind is refused — and each kind is tied to the media families its file header
// may declare, so a declared kind can never override what the bytes actually are
// (I-10: a declared type / extension is never trusted).
//
// Detection reuses the frozen I-10 header sniffer (`sniffMediaType`), so the
// binary-signature knowledge lives in exactly one place; this module only adds
// the family projection and the (header-only, never-decoding) text-format
// detection `data` assets need.
import { sniffMediaType } from "../cas/asset-admission.js";

/** The extended closed Asset kind set (existing seven plus four, ACR §6.1). */
export const ASSET_KINDS = [
  "image",
  "video",
  "audio",
  "font",
  "svg",
  "model",
  "lottie",
  "texture",
  "brand",
  "reference",
  "data",
] as const;

export type AssetKind = (typeof ASSET_KINDS)[number];

/** The media families a header can actually be (a kind maps onto one or more). */
export const MEDIA_FAMILIES = [
  "image",
  "video",
  "audio",
  "font",
  "model",
  "svg",
  "lottie",
  "data",
] as const;

export type MediaFamily = (typeof MEDIA_FAMILIES)[number];

/**
 * Header-detected MIME to media family. Executable / script MIMEs are
 * deliberately absent: `sniffMediaType` detects them so a spoof fails, and their
 * family is `null`, which the ingest path refuses (I-10).
 */
const MIME_FAMILY: Readonly<Record<string, MediaFamily>> = Object.freeze({
  "image/png": "image",
  "image/jpeg": "image",
  "image/gif": "image",
  "image/webp": "image",
  "image/svg+xml": "svg",
  "video/mp4": "video",
  // FP29-derivatives-license-binding: the `video.format.webm` derivative output.
  "video/webm": "video",
  "audio/mpeg": "audio",
  "audio/ogg": "audio",
  "audio/wav": "audio",
  "font/woff": "font",
  "font/woff2": "font",
  "font/ttf": "font",
  "font/otf": "font",
  "application/x-blender": "model",
  "application/vnd.lottie+json": "lottie",
  "application/json": "data",
  "application/xml": "data",
  "text/csv": "data",
});

/**
 * Which header families each declared kind may resolve to. A broader kind
 * (`reference`, `brand`, `texture`) still only admits real media of the families
 * it names; a mismatched declared kind is refused.
 */
const KIND_ALLOWED_FAMILIES: Readonly<Record<AssetKind, readonly MediaFamily[]>> = Object.freeze({
  image: ["image"],
  video: ["video"],
  audio: ["audio"],
  font: ["font"],
  svg: ["svg"],
  model: ["model"],
  lottie: ["lottie"],
  texture: ["image"],
  brand: ["image", "svg"],
  reference: ["image", "video", "audio"],
  data: ["data"],
});

/** True when `value` is one of the extended {@link ASSET_KINDS}. */
export function isAssetKind(value: unknown): value is AssetKind {
  return typeof value === "string" && (ASSET_KINDS as readonly string[]).includes(value);
}

/** The media family a header-detected MIME belongs to, or `null` for a non-media / executable type. */
export function familyFromMime(mimeType: string): MediaFamily | null {
  return MIME_FAMILY[mimeType] ?? null;
}

/** True when `kind` may be produced by a header of family `family`. */
export function isKindCompatibleWithFamily(kind: AssetKind, family: MediaFamily | null): boolean {
  if (family === null) return false;
  return KIND_ALLOWED_FAMILIES[kind].includes(family);
}

/** The header-detected media type and its family. */
export interface DetectedMedia {
  readonly mimeType: string;
  /** `null` for a detected executable / script payload, which is never an asset. */
  readonly family: MediaFamily | null;
}

/**
 * Header-only detection of a `data` asset's MIME (JSON / XML / CSV). Text formats
 * carry no binary magic, so this inspects the leading text only — it never
 * decodes, executes or renders the content (FP30 owns execution isolation).
 */
function sniffDataMime(header: Uint8Array): string | null {
  const text = new TextDecoder("utf-8", { fatal: false })
    .decode(header)
    .replace(/^\uFEFF/, "")
    .trimStart();
  if (text.length === 0) return null;
  const first = text[0];
  if (first === "{" || first === "[") return "application/json";
  if (first === "<" && (/^<\?xml/i.test(text) || /^<[a-zA-Z]/.test(text))) {
    return "application/xml";
  }
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  if (firstLine.includes(",") && /^[\x20-\x7e]*$/.test(firstLine)) return "text/csv";
  return null;
}

/**
 * Detects the real media type from a leading header slice. Binary and SVG/Lottie
 * detection reuse the frozen I-10 `sniffMediaType`; a data-family text format is
 * then recognised by its leading markup. Returns `null` when nothing matches.
 */
export function detectMedia(header: Uint8Array): DetectedMedia | null {
  const sniffed = sniffMediaType(header);
  if (sniffed !== null) {
    return { mimeType: sniffed, family: familyFromMime(sniffed) };
  }
  const dataMime = sniffDataMime(header);
  if (dataMime !== null) {
    return { mimeType: dataMime, family: "data" };
  }
  return null;
}
