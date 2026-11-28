// N09-09 security invariant closure — CAS asset admission policy (I-10).
//
// ARCHITECTURE.md §3 I-10: an external resource must be size-limited, streamed
// and validated by its file header / real MIME type (not by extension alone);
// `.blend` and other binary formats are treated as untrusted; and a CAS content
// hash is NEVER a security endorsement.
//
// N02-04 CAS-lite deliberately performs no byte I/O (node §8: "禁止实现实际的
// 文件字节读写 I/O"), so v1 has no importer to harden. This module is the pure
// admission policy a future CAS writer MUST run over the leading bytes before it
// stores them: it inspects only the caller-supplied header (no fs/network I/O,
// no code execution) and it takes no content hash parameter at all — a valid
// `sha256:` reference can never bypass the type/size checks.
import { CAS_HASH_PATTERN } from "./hash.js";

/** Default byte ceiling for one admitted asset (I-10 "字节上限"). */
export const MAX_ASSET_BYTES = 512 * 1024 * 1024;

/** Failure codes for {@link assertAssetAdmissible}. */
export type AssetAdmissionErrorCode =
  "asset-size-exceeded" | "asset-header-unknown" | "asset-mime-mismatch";

/** Raised when a candidate asset fails the I-10 admission policy. */
export class AssetAdmissionError extends Error {
  readonly code: AssetAdmissionErrorCode;

  constructor(code: AssetAdmissionErrorCode, message: string) {
    super(message);
    this.name = "AssetAdmissionError";
    this.code = code;
  }
}

/** A byte prefix (possibly at a fixed offset) that identifies a media type. */
interface MediaSignature {
  readonly mimeType: string;
  readonly offset: number;
  readonly bytes: readonly number[];
}

/**
 * Magic-byte signatures for the media types the v1 Asset `kind` enum admits
 * (`image`/`video`/`audio`/`font`/`svg`/`model`/`lottie`). Executable/script
 * signatures are included deliberately so an extension-spoofed payload is
 * recognised and rejected as a mismatch rather than passing as "unknown".
 */
const MEDIA_SIGNATURES: readonly MediaSignature[] = Object.freeze([
  { mimeType: "image/png", offset: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mimeType: "image/jpeg", offset: 0, bytes: [0xff, 0xd8, 0xff] },
  { mimeType: "image/gif", offset: 0, bytes: [0x47, 0x49, 0x46, 0x38] },
  { mimeType: "image/webp", offset: 8, bytes: [0x57, 0x45, 0x42, 0x50] },
  { mimeType: "video/mp4", offset: 4, bytes: [0x66, 0x74, 0x79, 0x70] },
  // FP29-derivatives-license-binding: the WebM/Matroska EBML header, so the
  // `video.format.webm` derivative can be admitted. Additive: one more recognised
  // signature, no relaxation of any existing check.
  { mimeType: "video/webm", offset: 0, bytes: [0x1a, 0x45, 0xdf, 0xa3] },
  { mimeType: "audio/mpeg", offset: 0, bytes: [0x49, 0x44, 0x33] },
  { mimeType: "audio/ogg", offset: 0, bytes: [0x4f, 0x67, 0x67, 0x53] },
  { mimeType: "audio/wav", offset: 8, bytes: [0x57, 0x41, 0x56, 0x45] },
  { mimeType: "font/woff", offset: 0, bytes: [0x77, 0x4f, 0x46, 0x46] },
  { mimeType: "font/woff2", offset: 0, bytes: [0x77, 0x4f, 0x46, 0x32] },
  { mimeType: "font/ttf", offset: 0, bytes: [0x00, 0x01, 0x00, 0x00] },
  { mimeType: "font/otf", offset: 0, bytes: [0x4f, 0x54, 0x54, 0x4f] },
  {
    mimeType: "application/x-blender",
    offset: 0,
    bytes: [0x42, 0x4c, 0x45, 0x4e, 0x44, 0x45, 0x52],
  },
  // Executable / script markers: never a valid asset, detected so spoofing fails.
  { mimeType: "application/x-msdownload", offset: 0, bytes: [0x4d, 0x5a] },
  { mimeType: "application/x-elf", offset: 0, bytes: [0x7f, 0x45, 0x4c, 0x46] },
  { mimeType: "text/x-shellscript", offset: 0, bytes: [0x23, 0x21] },
]);

/** MIME aliases normalized to the canonical signature type. */
const MIME_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "audio/mp3": "audio/mpeg",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "application/font-woff": "font/woff",
  "application/font-woff2": "font/woff2",
  "application/x-font-ttf": "font/ttf",
  "application/x-font-otf": "font/otf",
});

function matchesAt(header: Uint8Array, offset: number, bytes: readonly number[]): boolean {
  if (header.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i += 1) {
    if (header[offset + i] !== bytes[i]) return false;
  }
  return true;
}

function leadingAscii(header: Uint8Array, max: number): string {
  const end = Math.min(header.length, max);
  let out = "";
  for (let i = 0; i < end; i += 1) {
    out += String.fromCharCode(header[i] ?? 0);
  }
  return out;
}

/**
 * Detect the real media type from a leading header slice, or `null` when no
 * known signature matches. SVG and Lottie are text formats and are recognised by
 * their leading markup/JSON rather than a binary magic number.
 */
export function sniffMediaType(header: Uint8Array): string | null {
  for (const signature of MEDIA_SIGNATURES) {
    if (matchesAt(header, signature.offset, signature.bytes)) {
      return signature.mimeType;
    }
  }
  const text = leadingAscii(header, 64)
    .replace(/^\uFEFF/, "")
    .trimStart();
  const lower = text.toLowerCase();
  if (lower.startsWith("<svg") || (lower.startsWith("<?xml") && lower.includes("<svg"))) {
    return "image/svg+xml";
  }
  if (lower.startsWith("{") && /"(?:v|layers|fr|ip|op)"\s*:/.test(text)) {
    return "application/vnd.lottie+json";
  }
  return null;
}

/**
 * Normalize a declared MIME string to its canonical lowercase form. Exported
 * additively for FP28-asset-schema-media-cas, which compares a client-declared
 * media type (advisory, never trusted) against the header-detected type using
 * the SAME alias table the I-10 admission policy uses, so the two paths cannot
 * drift.
 */
export function normalizeDeclaredMime(mimeType: string): string {
  const bare = mimeType.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  return MIME_ALIASES[bare] ?? bare;
}

/** A candidate asset presented to the CAS for admission. */
export interface AssetAdmissionInput {
  /** Declared media type (advisory metadata; validated, not trusted). */
  readonly declaredMimeType: string;
  /** Declared size in bytes. */
  readonly sizeBytes: number;
  /** Leading bytes used for header validation. */
  readonly header: Uint8Array;
}

/**
 * Enforce the I-10 admission policy over a candidate asset.
 *
 * Order of checks: byte ceiling first (cheapest, bounds everything downstream),
 * then real header detection, then header-vs-declaration agreement. A `.blend`
 * (`application/x-blender`) is admitted only when it declares that untrusted
 * type; it is never auto-trusted as an image/video.
 *
 * @throws {AssetAdmissionError} `asset-size-exceeded` | `asset-header-unknown` |
 * `asset-mime-mismatch`.
 */
export function assertAssetAdmissible(input: AssetAdmissionInput): {
  readonly mimeType: string;
  readonly sizeBytes: number;
} {
  const { declaredMimeType, sizeBytes, header } = input;

  if (!Number.isInteger(sizeBytes) || sizeBytes < 0) {
    throw new AssetAdmissionError(
      "asset-size-exceeded",
      `asset size must be a non-negative integer, got ${JSON.stringify(sizeBytes)}`,
    );
  }
  if (sizeBytes > MAX_ASSET_BYTES) {
    throw new AssetAdmissionError(
      "asset-size-exceeded",
      `asset exceeds the byte ceiling (I-10): ${sizeBytes} > ${MAX_ASSET_BYTES}`,
    );
  }

  const detected = sniffMediaType(header);
  if (detected === null) {
    throw new AssetAdmissionError(
      "asset-header-unknown",
      "asset header does not match any admitted media signature (I-10)",
    );
  }

  const declared = normalizeDeclaredMime(declaredMimeType);
  if (declared !== detected) {
    throw new AssetAdmissionError(
      "asset-mime-mismatch",
      `declared type ${JSON.stringify(declaredMimeType)} disagrees with the file header ${JSON.stringify(detected)} (I-10)`,
    );
  }

  return { mimeType: detected, sizeBytes };
}

/**
 * Document, in code, that a CAS hash is not a security endorsement (I-10): a
 * syntactically valid `sha256:` reference is accepted by this helper regardless
 * of the bytes, which is exactly why it must never stand in for the header/size
 * checks in {@link assertAssetAdmissible}.
 */
export function isWellFormedContentHash(hash: string): boolean {
  return CAS_HASH_PATTERN.test(hash);
}
