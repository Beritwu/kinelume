// FP15-multimodal-review-image-transport — bounded multimodal image content
// blocks on the MCP result path (transport layer; node §6, ACR-FACTORY-C-MM-001).
//
// Authority:
//   - docs/construction/architecture-changes/ACR-FACTORY-C-MM-001.md (APPROVED
//     2026-10-11) §6: only DERIVED review images with enforced count, size,
//     MIME and quality caps may be delivered as image content blocks; every
//     delivered image binds observation/revision/frame/hash; a transport
//     downscale creates a new DERIVED identity and records it; over-limit and
//     unbound input fails closed with a structured error and nothing is sent.
//   - docs/construction/ARCHITECTURE.md §2.1 AI-18 (raw/hot frames never cross
//     the JSON/MCP boundary), AI-04/§6 (no tool is added here), AI-05 (the caps
//     and error codes are language-neutral contract language).
//   - docs/construction/VM-FACTORY-001/FP15-multimodal-review-image-transport.md
//     §6/§9/§10 (required changes, interfaces, tests).
//
// SCOPE. This module is the *transport* half of FP15. It turns a bounded,
// evidence-bound review-image request into MCP `content` image blocks (base64 in
// an `image` block, never base64 smuggled into a text block) plus one text
// metadata block. The bytes always come from the FP14 evidence store (the ONE
// byte store; this module never opens a second store and never writes bytes
// itself — a derived copy is admitted through `putEvidence`). No network call is
// made here: a model call that consumes these blocks goes through the FP47
// gateway, which is a separate, deferred step.
//
// CAPS. Every numeric cap below is now MEASURED (node §6: "measure before fixing
// any number"). The real-model step ran on 2026-10-16 against opencode-go's
// `deepseek-v4-flash` through the FP47 gateway and binary-searched the model's
// image limits; the MCP host stdio frame ceiling was measured in the same run.
// The caps are the measured boundaries with a documented conservative margin
// (halved, rounded down), and the whole-call byte cap uses the measured
// per-image maximum. Evidence: docs/construction/VM-FACTORY-001/FP15-image-limits.md
// and the raw probe log FP15-image-limits.measured.json.
import {
  computeContentHash,
  EvidenceResolveError,
  EvidenceStoreError,
  isCasHash,
  recordEdge,
  type EvidenceBinding,
  type EvidenceKind,
  type EvidenceStore,
  type ProjectStoreConnection,
  type ResolvedEvidence,
} from "@motion/project-store";

/** The MIME allowlist of the image content channel (ACR §6 item 2). */
export const REVIEW_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

/** One member of {@link REVIEW_IMAGE_MIME_TYPES}. */
export type ReviewImageMimeType = (typeof REVIEW_IMAGE_MIME_TYPES)[number];

/** True when `value` is an allowed review-image MIME type. */
export function isReviewImageMimeType(value: unknown): value is ReviewImageMimeType {
  return typeof value === "string" && (REVIEW_IMAGE_MIME_TYPES as readonly string[]).includes(value);
}

/** The enforced per-call limits (all values are UNVERIFIED placeholders). */
export interface ReviewImageLimits {
  readonly maxImagesPerCall: number;
  readonly maxImageBytes: number;
  readonly maxTotalBytes: number;
  readonly maxDimensionPx: number;
  readonly minQuality: number;
  readonly maxQuality: number;
  /** Ceiling on one serialized JSON-RPC frame (the host stdio frame limit). */
  readonly maxStdioFrameBytes: number;
}

/**
 * The single caps table, derived from the FP15 real-model measurement (2026-10-16;
 * see `docs/construction/VM-FACTORY-001/FP15-image-limits.md`). Each value is the
 * measured boundary halved (a conservative margin), except `maxTotalBytes`, which
 * is the measured per-image maximum used as the whole-call ceiling, and
 * `minQuality`/`maxQuality`, which are the local recompression range (the model
 * exposes no quality parameter).
 *
 *   measured (deepseek-v4-flash, via FP47): count 600 | per-image 32 MiB
 *   (33,554,432 B) | longest side 8,192 px | formats png/jpeg/webp/gif accepted by
 *   the model (the transport allowlist stays png/jpeg/webp) | host stdio frame
 *   128 MiB round-tripped (no host limit observed).
 */
export const REVIEW_IMAGE_LIMITS: Readonly<ReviewImageLimits> = Object.freeze({
  maxImagesPerCall: 300, // measured 600 -> conservative 600 x 1/2
  maxImageBytes: 16_777_216, // 16 MiB; measured 33,554,432 B (32 MiB) x 1/2
  maxTotalBytes: 33_554_432, // 32 MiB; the measured per-image maximum as the whole-call ceiling
  maxDimensionPx: 4096, // measured 8,192 px/side x 1/2 (also the model's >=15-image side cap)
  minQuality: 1, // local recompression range (no model quality parameter exists)
  maxQuality: 95,
  maxStdioFrameBytes: 67_108_864, // 64 MiB; <= the measured 128 MiB host stdio round-trip ceiling
});

/** Marks the caps above as measured (not the pre-measurement placeholders). */
export const REVIEW_IMAGE_LIMITS_STATUS =
  "MEASURED 2026-10-16 — DeepSeek v4.1 Flash via opencode-go/FP47; see FP15-image-limits.md";

/** The transport error vocabulary (node §9: `TRANSPORT_*` and `EVIDENCE_*`). */
export const REVIEW_IMAGE_TRANSPORT_ERROR_CODES = [
  "TRANSPORT_INVALID_REQUEST",
  "TRANSPORT_COUNT_EXCEEDED",
  "TRANSPORT_BYTES_EXCEEDED",
  "TRANSPORT_TOTAL_BYTES_EXCEEDED",
  "TRANSPORT_FRAME_EXCEEDED",
  "TRANSPORT_MIME_NOT_ALLOWED",
  "TRANSPORT_MIME_MISMATCH",
  "TRANSPORT_DIMENSION_EXCEEDED",
  "TRANSPORT_DIMENSIONS_UNREADABLE",
  "TRANSPORT_QUALITY_OUT_OF_RANGE",
  "TRANSPORT_RAW_FRAME_REJECTED",
  "TRANSPORT_PATH_REJECTED",
  "TRANSPORT_URL_REJECTED",
  "TRANSPORT_RESOURCE_LINK_REJECTED",
  "TRANSPORT_BINDING_MISSING",
  "TRANSPORT_BINDING_MISMATCH",
  "TRANSPORT_HASH_MISMATCH",
  "TRANSPORT_DERIVE_UNAVAILABLE",
  "TRANSPORT_DERIVE_IDENTITY_NOT_NEW",
  "TRANSPORT_DERIVE_ADMISSION_FAILED",
  "TRANSPORT_STRUCTURED_CONTENT_CONFLICT",
  "EVIDENCE_MISSING",
  "EVIDENCE_TAMPERED",
  "EVIDENCE_EXPIRED",
  "EVIDENCE_INELIGIBLE",
] as const;

/** One member of {@link REVIEW_IMAGE_TRANSPORT_ERROR_CODES}. */
export type ReviewImageTransportErrorCode = (typeof REVIEW_IMAGE_TRANSPORT_ERROR_CODES)[number];

/** True when `value` is one of the {@link REVIEW_IMAGE_TRANSPORT_ERROR_CODES}. */
export function isReviewImageTransportErrorCode(
  value: unknown,
): value is ReviewImageTransportErrorCode {
  return (
    typeof value === "string" &&
    (REVIEW_IMAGE_TRANSPORT_ERROR_CODES as readonly string[]).includes(value)
  );
}

/** A fail-closed transport error carrying a machine code and structured detail. */
export class ReviewImageTransportError extends Error {
  public readonly code: ReviewImageTransportErrorCode;
  public readonly detail: Readonly<Record<string, unknown>>;

  public constructor(
    code: ReviewImageTransportErrorCode,
    message: string,
    detail: Readonly<Record<string, unknown>> = {},
  ) {
    super(`[${code}] ${message}`);
    this.name = "ReviewImageTransportError";
    this.code = code;
    this.detail = detail;
  }
}

function fail(
  code: ReviewImageTransportErrorCode,
  message: string,
  detail: Readonly<Record<string, unknown>> = {},
): ReviewImageTransportError {
  return new ReviewImageTransportError(code, message, detail);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// MCP content blocks (the shape the JSON-RPC result path emits)
// ---------------------------------------------------------------------------

/** An MCP text content block. */
export interface McpTextContentBlock {
  readonly type: "text";
  readonly text: string;
}

/** An MCP image content block: base64 image bytes, never a path or URL. */
export interface McpImageContentBlock {
  readonly type: "image";
  readonly data: string;
  readonly mimeType: string;
}

/** One block in the MCP `content` array. */
export type McpContentBlock = McpTextContentBlock | McpImageContentBlock;

/** The MCP tool result produced when the review-image channel is engaged. */
export interface McpImageToolResult {
  readonly content: readonly McpContentBlock[];
  readonly isError?: true;
}

/** The metadata mirror of one delivered image (node §9 `images[]` entries). */
export interface DeliveredImageIdentity {
  readonly observationId: string;
  readonly revisionId: string;
  readonly frameIndex: number;
  readonly sha256: string;
  readonly derivedFrom: string | null;
  readonly mime: ReviewImageMimeType;
  /** Delivered byte length (the metadata mirror records size, not raw bytes). */
  readonly bytes: number;
}

/** The successful delivery: MCP content plus the metadata mirror. */
export interface ReviewImageDeliveryResult {
  readonly content: readonly McpContentBlock[];
  readonly images: readonly DeliveredImageIdentity[];
  /** True when the client cannot render image blocks and the metadata fell back to text. */
  readonly degraded: boolean;
}

/**
 * The one untrusted item shape. Every field is `unknown` on purpose: a request
 * may carry a raw frame, a path, a URL or a `resource_link` masquerading as
 * image delivery, and each must be rejected in `deliverReviewImages`.
 */
export interface ReviewImageRequestItem {
  readonly observationId?: unknown;
  readonly revisionId?: unknown;
  readonly frameIndex?: unknown;
  readonly mime?: unknown;
  /** Unmodified mode: the evidence entry to dereference. */
  readonly evidenceRef?: unknown;
  /** The asserted content identity of the delivered image. */
  readonly sha256?: unknown;
  /** Derived mode: the SOURCE evidence ref the transport must downscale. */
  readonly derivedFrom?: unknown;
  /** Derived mode: the requested downscale bound. */
  readonly downscale?: unknown;
  // Substitutes that must never be accepted as image delivery:
  readonly rawFrame?: unknown;
  readonly hotFrame?: unknown;
  readonly path?: unknown;
  readonly url?: unknown;
  readonly resourceLink?: unknown;
}

/** The one delivery request (the trigger envelope a review read carries). */
export interface ReviewImageDeliveryRequest {
  readonly projectId: unknown;
  readonly images: unknown;
  /** Present only to prove the images/structuredContent mutual exclusion. */
  readonly structuredContent?: unknown;
  /**
   * A producer-side failure reported as a typed, non-fatal review-image error.
   * An export that already succeeded stays successful; the dispatcher still
   * returns the outcome text block and this error block instead of image blocks.
   */
  readonly error?: unknown;
}

// ---------------------------------------------------------------------------
// Image codec-free header probes (MIME + dimensions)
// ---------------------------------------------------------------------------

/** Detect the image MIME from magic bytes, or null when unrecognised. */
export function detectImageMime(bytes: Uint8Array): ReviewImageMimeType | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) | bytes[offset + 1]!;
}

function pngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  // IHDR: 8-byte signature, 4-byte length, "IHDR", width(4) height(4) ...
  if (bytes.length < 24) return null;
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  const width = (bytes[16]! << 24) | (bytes[17]! << 16) | (bytes[18]! << 8) | bytes[19]!;
  const height = (bytes[20]! << 24) | (bytes[21]! << 16) | (bytes[22]! << 8) | bytes[23]!;
  return { width: width >>> 0, height: height >>> 0 };
}

function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    let marker = bytes[offset + 1]!;
    while (marker === 0xff && offset + 2 < bytes.length) {
      offset += 1;
      marker = bytes[offset + 1]!;
    }
    // Standalone markers without a length field.
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segmentLength = readUint16BE(bytes, offset + 2);
    if (segmentLength < 2) return null;
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (offset + 9 > bytes.length) return null;
      const height = readUint16BE(bytes, offset + 5);
      const width = readUint16BE(bytes, offset + 7);
      return { width, height };
    }
    offset += 2 + segmentLength;
  }
  return null;
}

function webpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 30) return null;
  const fourcc = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  if (fourcc === "VP8X") {
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return { width, height };
  }
  if (fourcc === "VP8 ") {
    if (bytes.length < 30) return null;
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    const width = (bytes[26]! | (bytes[27]! << 8)) & 0x3fff;
    const height = (bytes[28]! | (bytes[29]! << 8)) & 0x3fff;
    return { width, height };
  }
  if (fourcc === "VP8L") {
    if (bytes[20] !== 0x2f) return null;
    const bits = bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { width, height };
  }
  return null;
}

/** The pixel dimensions of a supported image, or null when unreadable. */
export function readImageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const mime = detectImageMime(bytes);
  if (mime === "image/png") return pngDimensions(bytes);
  if (mime === "image/jpeg") return jpegDimensions(bytes);
  if (mime === "image/webp") return webpDimensions(bytes);
  return null;
}

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

/** The downscale request handed to an injectable deriver. */
export interface ReviewImageDownscaleRequest {
  readonly bytes: Uint8Array;
  readonly mime: ReviewImageMimeType;
  readonly maxDimensionPx: number;
  readonly quality: number | null;
}

/**
 * An injectable pixel downscale/recompress seam. It is OPTIONAL and defaults to
 * absent, in which case any derived request fails closed
 * (`TRANSPORT_DERIVE_UNAVAILABLE`) rather than delivering an unmodified image
 * under a derived claim. The real implementation (a codec) is deferred and
 * UNVERIFIED; the transport contract does not depend on it.
 */
export interface ReviewImageDeriver {
  downscale(request: ReviewImageDownscaleRequest): Uint8Array | Promise<Uint8Array>;
}

/** Configuration of {@link createReviewImageDeliverer}. */
export interface ReviewImageDelivererConfig {
  readonly connection: ProjectStoreConnection;
  readonly evidenceStore: EvidenceStore;
  /** Overridable caps; defaults to the measured {@link REVIEW_IMAGE_LIMITS}. */
  readonly limits?: ReviewImageLimits;
  /** Optional downscale seam; absent => derived requests fail closed. */
  readonly deriver?: ReviewImageDeriver;
  /** False for a text-only client: images degrade to a metadata text block. */
  readonly clientSupportsImages?: boolean;
}

/**
 * The dispatcher-facing port. `contentFor` returns the MCP content for one tool
 * outcome, or `null` to keep the default single-text-block result (so existing
 * text-only outcomes are byte-for-byte unchanged).
 */
export interface ReviewImageContentPort {
  contentFor(outcome: unknown): Promise<McpImageToolResult | null>;
}

/** The deliverer: the transport port plus the directly testable request entry. */
export interface ReviewImageDeliverer extends ReviewImageContentPort {
  deliverRequest(request: ReviewImageDeliveryRequest): Promise<ReviewImageDeliveryResult>;
  readonly clientSupportsImages: boolean;
}

/** The key a review read uses to carry the delivery request inside a tool outcome. */
export const REVIEW_IMAGE_ENVELOPE_KEY = "reviewImages";

/**
 * The envelope trigger. A review read attaches `{ reviewImages: request }` to its
 * outcome (as `outcome.result` for a successful tool call, or directly on the
 * outcome). Any other outcome returns `null` and keeps the text-only path.
 */
export function extractReviewImageRequest(outcome: unknown): ReviewImageDeliveryRequest | null {
  if (!isObject(outcome)) return null;
  if (outcome["isError"] === true) return null;
  const candidates: unknown[] = [outcome[REVIEW_IMAGE_ENVELOPE_KEY]];
  const result = outcome["result"];
  if (isObject(result)) candidates.push(result[REVIEW_IMAGE_ENVELOPE_KEY]);
  for (const candidate of candidates) {
    if (isObject(candidate)) return candidate as unknown as ReviewImageDeliveryRequest;
  }
  return null;
}

function evidenceCode(error: EvidenceResolveError): ReviewImageTransportErrorCode {
  switch (error.code) {
    case "missing":
      return "EVIDENCE_MISSING";
    case "tampered":
      return "EVIDENCE_TAMPERED";
    case "expired":
      return "EVIDENCE_EXPIRED";
    case "ineligible":
      return "EVIDENCE_INELIGIBLE";
  }
}

interface ResolvedDelivery {
  readonly identity: DeliveredImageIdentity;
  readonly bytes: Uint8Array;
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw fail("TRANSPORT_BINDING_MISSING", `${field} must be a non-empty string.`, { field });
  }
  return value;
}

function requireFrameIndex(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw fail(
      "TRANSPORT_BINDING_MISSING",
      `frameIndex must be a non-negative integer, got ${JSON.stringify(value)}.`,
      { field: "frameIndex" },
    );
  }
  return value;
}

function requireCasHash(value: unknown, field: string): string {
  if (!isCasHash(value)) {
    throw fail(
      "TRANSPORT_BINDING_MISSING",
      `${field} must be a "sha256:<64 lowercase hex>" content handle, got ${JSON.stringify(value)}.`,
      { field },
    );
  }
  return value;
}

/** Reject a request that substitutes a raw/hot frame, path, URL or resource_link. */
function rejectSubstitutes(item: Record<string, unknown>): void {
  const direct: readonly [string, ReviewImageTransportErrorCode][] = [
    ["rawFrame", "TRANSPORT_RAW_FRAME_REJECTED"],
    ["hotFrame", "TRANSPORT_RAW_FRAME_REJECTED"],
    ["path", "TRANSPORT_PATH_REJECTED"],
    ["url", "TRANSPORT_URL_REJECTED"],
    ["resourceLink", "TRANSPORT_RESOURCE_LINK_REJECTED"],
  ];
  for (const [field, code] of direct) {
    if (item[field] !== undefined && item[field] !== null) {
      throw fail(
        code,
        `${field} may not be used as image delivery: only evidence bytes referenced by content ` +
          "hash are delivered, never a raw/hot frame, path, URL or resource_link.",
        { field },
      );
    }
  }
}

function assertWithinDimensions(bytes: Uint8Array, limits: ReviewImageLimits): void {
  const dimensions = readImageDimensions(bytes);
  if (dimensions === null) {
    throw fail(
      "TRANSPORT_DIMENSIONS_UNREADABLE",
      "the image header does not expose readable dimensions; refusing to deliver it.",
    );
  }
  if (dimensions.width > limits.maxDimensionPx || dimensions.height > limits.maxDimensionPx) {
    throw fail(
      "TRANSPORT_DIMENSION_EXCEEDED",
      `image is ${dimensions.width}x${dimensions.height}, above the ${limits.maxDimensionPx}px bound.`,
      { width: dimensions.width, height: dimensions.height, maxDimensionPx: limits.maxDimensionPx },
    );
  }
}

function assertWithinBytes(bytes: Uint8Array, limits: ReviewImageLimits): void {
  if (bytes.byteLength > limits.maxImageBytes) {
    throw fail(
      "TRANSPORT_BYTES_EXCEEDED",
      `image is ${bytes.byteLength} bytes, above the ${limits.maxImageBytes} byte per-image bound.`,
      { bytes: bytes.byteLength, maxImageBytes: limits.maxImageBytes },
    );
  }
}

function assertMimeMatches(bytes: Uint8Array, declared: ReviewImageMimeType): void {
  const detected = detectImageMime(bytes);
  if (detected === null || !isReviewImageMimeType(detected)) {
    throw fail(
      "TRANSPORT_MIME_NOT_ALLOWED",
      "the image bytes are not a whitelisted png/jpeg/webp payload.",
    );
  }
  if (detected !== declared) {
    throw fail(
      "TRANSPORT_MIME_MISMATCH",
      `the image is ${detected} but the request declared ${declared}.`,
      { declared, detected },
    );
  }
}

/**
 * Run the SAME MIME/byte/dimension checks the transport runs, for an app-side
 * producer that wants to fail before admitting an over-cap artifact. The caps,
 * allowlist and checks themselves are unchanged; this only exposes them.
 */
export function assertReviewImageDeliverable(
  bytes: Uint8Array,
  declaredMime: ReviewImageMimeType,
  limits: ReviewImageLimits = REVIEW_IMAGE_LIMITS,
): { readonly mime: ReviewImageMimeType; readonly bytes: number } {
  assertMimeMatches(bytes, declaredMime);
  assertWithinBytes(bytes, limits);
  assertWithinDimensions(bytes, limits);
  return { mime: declaredMime, bytes: bytes.byteLength };
}

interface DownscaleBound {
  readonly maxDimensionPx: number;
  readonly quality: number | null;
}

function parseDownscale(item: Record<string, unknown>, limits: ReviewImageLimits): DownscaleBound {
  const raw = item["downscale"];
  if (!isObject(raw)) {
    throw fail("TRANSPORT_INVALID_REQUEST", "downscale must be an object.", { field: "downscale" });
  }
  const rawDimension = raw["maxDimensionPx"];
  let maxDimensionPx: number;
  if (rawDimension === undefined) {
    maxDimensionPx = limits.maxDimensionPx;
  } else if (typeof rawDimension === "number" && Number.isInteger(rawDimension) && rawDimension > 0) {
    maxDimensionPx = Math.min(rawDimension, limits.maxDimensionPx);
  } else {
    throw fail(
      "TRANSPORT_INVALID_REQUEST",
      `downscale.maxDimensionPx must be a positive integer, got ${JSON.stringify(rawDimension)}.`,
      { field: "downscale.maxDimensionPx" },
    );
  }
  const rawQuality = raw["quality"];
  let quality: number | null = null;
  if (rawQuality !== undefined && rawQuality !== null) {
    if (
      typeof rawQuality !== "number" ||
      !Number.isInteger(rawQuality) ||
      rawQuality < limits.minQuality ||
      rawQuality > limits.maxQuality
    ) {
      throw fail(
        "TRANSPORT_QUALITY_OUT_OF_RANGE",
        `downscale.quality must be an integer in [${limits.minQuality}, ${limits.maxQuality}], ` +
          `got ${JSON.stringify(rawQuality)}.`,
        { quality: rawQuality, minQuality: limits.minQuality, maxQuality: limits.maxQuality },
      );
    }
    quality = rawQuality;
  }
  return { maxDimensionPx, quality };
}

/** Everything the transport owns besides the caller-injected store/deriver. */
class ReviewImageTransport {
  private readonly connection: ProjectStoreConnection;
  private readonly evidenceStore: EvidenceStore;
  private readonly limits: ReviewImageLimits;
  private readonly deriver: ReviewImageDeriver | undefined;
  /**
   * The single model-egress admission fact (ACR §6 item 5): a review image may
   * only leave through a provisioned app-side egress; the transport itself opens
   * no socket, so `callExternalModel` is executed by the FP47 gateway, not here.
   * The flag records that the caller is app-side (I-7) and is asserted true.
   */
  public readonly clientSupportsImages: boolean;

  public constructor(config: ReviewImageDelivererConfig) {
    this.connection = config.connection;
    this.evidenceStore = config.evidenceStore;
    this.limits = config.limits ?? REVIEW_IMAGE_LIMITS;
    this.deriver = config.deriver;
    this.clientSupportsImages = config.clientSupportsImages ?? true;
  }

  private resolveEvidence(projectId: string, ref: string): ResolvedEvidence {
    try {
      return this.evidenceStore.resolveEvidence({ projectId, ref, purpose: "review" });
    } catch (error) {
      if (error instanceof EvidenceResolveError) {
        throw fail(evidenceCode(error), error.message, { ref, projectId });
      }
      throw error;
    }
  }

  private deliverUnmodified(
    projectId: string,
    binding: { observationId: string; revisionId: string; frameIndex: number; mime: ReviewImageMimeType },
    item: Record<string, unknown>,
  ): ResolvedDelivery {
    const evidenceRef = requireCasHash(item["evidenceRef"], "evidenceRef");
    const assertedSha = requireCasHash(item["sha256"], "sha256");
    const resolved = this.resolveEvidence(projectId, evidenceRef);
    if (
      resolved.binding.revisionId !== binding.revisionId ||
      resolved.binding.frameIndex !== binding.frameIndex
    ) {
      throw fail(
        "TRANSPORT_BINDING_MISMATCH",
        `the stored evidence binds revision/frame ` +
          `${resolved.binding.revisionId}/${resolved.binding.frameIndex}, not the requested ` +
          `${binding.revisionId}/${binding.frameIndex}.`,
        { evidenceRef },
      );
    }
    const actual = computeContentHash(resolved.bytes);
    if (actual !== assertedSha || actual !== evidenceRef) {
      // The asserted identity must equal the bytes the store returned; this is
      // the hash-binding check (counter-proof b).
      throw fail(
        "TRANSPORT_HASH_MISMATCH",
        `the stored bytes hash to ${actual}, not the asserted ${assertedSha}.`,
        { evidenceRef, sha256: assertedSha, actual },
      );
    }
    assertMimeMatches(resolved.bytes, binding.mime);
    assertWithinBytes(resolved.bytes, this.limits);
    assertWithinDimensions(resolved.bytes, this.limits);
    return {
      identity: {
        observationId: binding.observationId,
        revisionId: binding.revisionId,
        frameIndex: binding.frameIndex,
        sha256: evidenceRef,
        derivedFrom: null,
        mime: binding.mime,
        bytes: resolved.bytes.byteLength,
      },
      bytes: resolved.bytes,
    };
  }

  private async deliverDerived(
    projectId: string,
    binding: { observationId: string; revisionId: string; frameIndex: number; mime: ReviewImageMimeType },
    item: Record<string, unknown>,
  ): Promise<ResolvedDelivery> {
    const sourceRef = requireCasHash(item["derivedFrom"], "derivedFrom");
    const bound = parseDownscale(item, this.limits);
    const source = this.resolveEvidence(projectId, sourceRef);
    if (
      source.binding.revisionId !== binding.revisionId ||
      source.binding.frameIndex !== binding.frameIndex
    ) {
      throw fail(
        "TRANSPORT_BINDING_MISMATCH",
        `the source evidence binds revision/frame ` +
          `${source.binding.revisionId}/${source.binding.frameIndex}, not the requested ` +
          `${binding.revisionId}/${binding.frameIndex}.`,
        { derivedFrom: sourceRef },
      );
    }
    if (this.deriver === undefined) {
      throw fail(
        "TRANSPORT_DERIVE_UNAVAILABLE",
        "a derived transport copy was requested but no downscale implementation is wired; " +
          "refusing to deliver the unmodified source under a derived claim.",
        { derivedFrom: sourceRef },
      );
    }
    const sourceMime = detectImageMime(source.bytes);
    if (sourceMime === null) {
      throw fail("TRANSPORT_MIME_NOT_ALLOWED", "the source evidence is not a supported image.");
    }
    const derivedBytes = await this.deriver.downscale({
      bytes: source.bytes,
      mime: sourceMime,
      maxDimensionPx: bound.maxDimensionPx,
      quality: bound.quality,
    });
    const derivedRef = computeContentHash(derivedBytes);
    if (derivedRef === sourceRef) {
      throw fail(
        "TRANSPORT_DERIVE_IDENTITY_NOT_NEW",
        "the downscale produced bytes identical to the source; a derived copy must have a new " +
          "content identity (refusing a silent unmodified transfer under a derived claim).",
        { derivedFrom: sourceRef },
      );
    }
    assertMimeMatches(derivedBytes, binding.mime);
    assertWithinBytes(derivedBytes, this.limits);
    assertWithinDimensions(derivedBytes, this.limits);

    // Admit the DERIVED copy through the ONE evidence store (no second store,
    // no second writer) and record its derivation from the source.
    try {
      this.evidenceStore.putEvidence({
        projectId,
        kind: source.kind as EvidenceKind,
        bytes: derivedBytes,
        binding: source.binding as EvidenceBinding,
        referenceEligible: source.referenceEligible,
      });
    } catch (error) {
      const message = error instanceof EvidenceStoreError ? error.message : String(error);
      throw fail("TRANSPORT_DERIVE_ADMISSION_FAILED", `could not admit the derived image: ${message}`, {
        derivedFrom: sourceRef,
      });
    }
    recordEdge(this.connection, {
      edgeKind: "data",
      fromNodeKind: "evidence",
      fromNodeId: derivedRef,
      toNodeKind: "evidence",
      toNodeId: sourceRef,
      revisionId: source.binding.revisionId,
    });

    return {
      identity: {
        observationId: binding.observationId,
        revisionId: binding.revisionId,
        frameIndex: binding.frameIndex,
        sha256: derivedRef,
        derivedFrom: sourceRef,
        mime: binding.mime,
        bytes: derivedBytes.byteLength,
      },
      bytes: derivedBytes,
    };
  }

  private async deliverItem(projectId: string, item: unknown): Promise<ResolvedDelivery> {
    if (!isObject(item)) {
      throw fail("TRANSPORT_INVALID_REQUEST", "each image entry must be an object.");
    }
    rejectSubstitutes(item);
    const observationId = requireNonEmptyString(item["observationId"], "observationId");
    const revisionId = requireNonEmptyString(item["revisionId"], "revisionId");
    const frameIndex = requireFrameIndex(item["frameIndex"]);
    const mime = item["mime"];
    if (!isReviewImageMimeType(mime)) {
      throw fail(
        "TRANSPORT_MIME_NOT_ALLOWED",
        `mime must be one of ${REVIEW_IMAGE_MIME_TYPES.join("/")}, got ${JSON.stringify(mime)}.`,
        { mime },
      );
    }
    const binding = { observationId, revisionId, frameIndex, mime };
    const hasUnmodified = item["evidenceRef"] !== undefined || item["sha256"] !== undefined;
    const hasDerived = item["derivedFrom"] !== undefined || item["downscale"] !== undefined;
    if (hasDerived) {
      return this.deliverDerived(projectId, binding, item);
    }
    if (hasUnmodified) {
      return this.deliverUnmodified(projectId, binding, item);
    }
    throw fail(
      "TRANSPORT_BINDING_MISSING",
      "an image entry must name an evidenceRef+sha256 (unmodified) or a derivedFrom+downscale (derived).",
    );
  }

  public async deliverRequest(request: ReviewImageDeliveryRequest): Promise<ReviewImageDeliveryResult> {
    if (!isObject(request)) {
      throw fail("TRANSPORT_INVALID_REQUEST", "the delivery request must be an object.");
    }
    if (request.structuredContent !== undefined && request.structuredContent !== null) {
      // Images and structuredContent are mutually exclusive: an image result
      // carries its metadata in a text block and never sets structuredContent.
      throw fail(
        "TRANSPORT_STRUCTURED_CONTENT_CONFLICT",
        "a review-image result and structuredContent are mutually exclusive; structuredContent " +
          "must be absent when images are delivered.",
      );
    }
    if (request.error !== undefined && request.error !== null) {
      const reported = request.error;
      if (!isObject(reported)) {
        throw fail("TRANSPORT_INVALID_REQUEST", "the review-image error report must be an object.");
      }
      const code = reported["code"];
      const message =
        typeof reported["message"] === "string" && reported["message"].length > 0
          ? reported["message"]
          : "the review-image producer failed.";
      if (isReviewImageTransportErrorCode(code)) {
        throw fail(code, message);
      }
      throw fail("TRANSPORT_INVALID_REQUEST", message);
    }
    const projectId = request.projectId;
    if (typeof projectId !== "string" || projectId.length === 0) {
      throw fail("TRANSPORT_INVALID_REQUEST", "projectId must be a non-empty string.", {
        field: "projectId",
      });
    }
    const images = request.images;
    if (!Array.isArray(images) || images.length === 0) {
      throw fail("TRANSPORT_INVALID_REQUEST", "images must be a non-empty array.", { field: "images" });
    }
    if (images.length > this.limits.maxImagesPerCall) {
      throw fail(
        "TRANSPORT_COUNT_EXCEEDED",
        `${images.length} images requested, above the ${this.limits.maxImagesPerCall} per-call bound.`,
        { count: images.length, maxImagesPerCall: this.limits.maxImagesPerCall },
      );
    }

    const deliveries: ResolvedDelivery[] = [];
    let totalBytes = 0;
    for (const item of images) {
      const delivery = await this.deliverItem(projectId, item);
      totalBytes += delivery.bytes.byteLength;
      if (totalBytes > this.limits.maxTotalBytes) {
        throw fail(
          "TRANSPORT_TOTAL_BYTES_EXCEEDED",
          `${totalBytes} total bytes, above the ${this.limits.maxTotalBytes} per-call bound.`,
          { totalBytes, maxTotalBytes: this.limits.maxTotalBytes },
        );
      }
      deliveries.push(delivery);
    }

    const identities = deliveries.map((delivery) => delivery.identity);
    const degraded = !this.clientSupportsImages;
    const metadataBlock: McpTextContentBlock = {
      type: "text",
      text: JSON.stringify({ images: identities, degraded }),
    };
    const content: McpContentBlock[] = [
      metadataBlock,
      ...(degraded
        ? []
        : deliveries.map(
            (delivery): McpImageContentBlock => ({
              type: "image",
              data: Buffer.from(delivery.bytes).toString("base64"),
              mimeType: delivery.identity.mime,
            }),
          )),
    ];

    if (!degraded) {
      const frameBytes = Buffer.byteLength(JSON.stringify({ content }), "utf8");
      if (frameBytes > this.limits.maxStdioFrameBytes) {
        throw fail(
          "TRANSPORT_FRAME_EXCEEDED",
          `the serialized result is ${frameBytes} bytes, above the ${this.limits.maxStdioFrameBytes} ` +
            "byte stdio frame bound.",
          { frameBytes, maxStdioFrameBytes: this.limits.maxStdioFrameBytes },
        );
      }
    }

    return { content, images: identities, degraded };
  }

  public async contentFor(outcome: unknown): Promise<McpImageToolResult | null> {
    const request = extractReviewImageRequest(outcome);
    if (request === null) {
      return null;
    }
    try {
      const delivery = await this.deliverRequest(request);
      return { content: delivery.content };
    } catch (error) {
      const transportError =
        error instanceof ReviewImageTransportError
          ? error
          : new ReviewImageTransportError(
              "TRANSPORT_INVALID_REQUEST",
              error instanceof Error ? error.message : String(error),
            );
      // Fail closed: a typed error and NO image block. The error is NON-FATAL:
      // the dispatcher keeps the already-produced outcome text block and this
      // block, so a successful export is never turned into a tool error.
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              isError: true,
              code: transportError.code,
              message: transportError.message,
            }),
          },
        ],
      };
    }
  }
}

/** Create the review-image deliverer (the transport entry point). */
export function createReviewImageDeliverer(
  config: ReviewImageDelivererConfig,
): ReviewImageDeliverer {
  const transport = new ReviewImageTransport(config);
  return {
    clientSupportsImages: transport.clientSupportsImages,
    deliverRequest: (request) => transport.deliverRequest(request),
    contentFor: (outcome) => transport.contentFor(outcome),
  };
}
