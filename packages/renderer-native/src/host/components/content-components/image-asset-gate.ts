// FP37-content-component-pack-v1 — the CAS-only image asset gate for the
// `content.image` component (node document §6 item 5; I-7).
//
// The image placement component places a CAS asset reference and NEVER a path or
// URL. A reference is a `sha256:<hex>` content address into a reviewed, hash-
// locked registry; an external URL, a filesystem path, or an unregistered
// address is refused fail-closed. Browser-safe and dependency-free (the same gate
// runs in the Node tests and inside the bundled composition page).
import { contentAddressOf } from "@motion/core/scene-source";

/** Stable codes emitted by the image asset gate. */
export const IMAGE_ASSET_GATE_ERROR_CODES = [
  "IMAGE_ASSET_NOT_REGISTERED",
  "IMAGE_ASSET_NOT_REVIEWED",
  "IMAGE_ASSET_EXTERNAL_URL",
  "IMAGE_ASSET_INVALID_ADDRESS",
  "IMAGE_ASSET_INVALID_ENTRY",
] as const;

export type ImageAssetGateErrorCode = (typeof IMAGE_ASSET_GATE_ERROR_CODES)[number];

/** Structured, fail-closed error raised by the image asset gate. */
export class ImageAssetGateError extends Error {
  public readonly code: ImageAssetGateErrorCode;

  public constructor(code: ImageAssetGateErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "ImageAssetGateError";
    this.code = code;
  }
}

/** A candidate reviewed image entry (`dataUri` is self-contained, never a URL). */
export interface ImageAssetEntryInput {
  readonly id: string;
  /** A self-contained `data:image/...;base64,...` URI. Never a network URL. */
  readonly dataUri: string;
  readonly reviewed: boolean;
  /**
   * Optional pre-verified `sha256:<64-hex>` CAS content address (e.g. raw binary
   * digest of a project-admitted FP28/FP29 image asset). When omitted, defaults
   * to `contentAddressOf(dataUri)` (backward-compatible with FP37 static assets).
   */
  readonly hash?: string;
}

/** A registered, hash-locked, reviewed image asset. */
export interface ImageAssetEntry {
  readonly id: string;
  readonly hash: string;
  readonly reviewed: true;
  readonly dataUri: string;
}

/** A frozen, hash-locked set of reviewed images, looked up by content address. */
export interface ImageAssetRegistry {
  lookup(hash: string): ImageAssetEntry | null;
  require(hash: string): ImageAssetEntry;
  has(hash: string): boolean;
  hashes(): readonly string[];
  entries(): readonly ImageAssetEntry[];
}

const CAS_ADDRESS = /^sha256:[0-9a-f]{64}$/;
const EXTERNAL_SCHEME = /^(?:https?|wss?|ftp|file):\/\//i;
const PATH_LIKE = /(?:^|[^0-9a-z_])(?:\/|\\|\.\.\/|\.\.\\|[a-z]:[\\/])/i;
const FLAT_ID = /^[a-z0-9][a-z0-9-]*$/;

/** True when the value is a well-formed `sha256:<hex>` CAS content address. */
export function isImageCasAddress(value: unknown): value is string {
  return typeof value === "string" && CAS_ADDRESS.test(value);
}

/** True when the value names a path or an external network URL. */
export function isImagePathOrUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.startsWith("data:") || trimmed.startsWith("blob:") || trimmed.startsWith("about:")) {
    return false;
  }
  return EXTERNAL_SCHEME.test(trimmed) || trimmed.startsWith("//") || PATH_LIKE.test(trimmed);
}

/**
 * Validate an image reference: refuse a path/URL first, then require a CAS
 * content address. Fail-closed and explicit (no silent fallback).
 */
export function assertImageCasAddress(value: unknown): string {
  if (isImagePathOrUrl(value)) {
    throw new ImageAssetGateError(
      "IMAGE_ASSET_EXTERNAL_URL",
      `image reference ${JSON.stringify(value)} is a path or external URL; the component places CAS assets only (I-7).`,
    );
  }
  if (!isImageCasAddress(value)) {
    throw new ImageAssetGateError(
      "IMAGE_ASSET_INVALID_ADDRESS",
      `image reference ${JSON.stringify(value)} is not a sha256:<hex> CAS content address.`,
    );
  }
  return value;
}

/** Build a fail-closed registry from reviewed host entries (hash-locked at build). */
export function createImageAssetRegistry(
  inputs: readonly ImageAssetEntryInput[],
): ImageAssetRegistry {
  const byHash = new Map<string, ImageAssetEntry>();
  const order: ImageAssetEntry[] = [];
  for (const input of inputs) {
    if (
      typeof input.id !== "string" ||
      !FLAT_ID.test(input.id) ||
      typeof input.dataUri !== "string" ||
      input.dataUri.trim().length === 0
    ) {
      throw new ImageAssetGateError(
        "IMAGE_ASSET_INVALID_ENTRY",
        `image entry is malformed: ${JSON.stringify({ id: input.id })}`,
      );
    }
    if (input.reviewed !== true) {
      throw new ImageAssetGateError(
        "IMAGE_ASSET_NOT_REVIEWED",
        `image ${JSON.stringify(input.id)} is not reviewed; only reviewed assets are admitted.`,
      );
    }
    if (
      isImagePathOrUrl(input.dataUri) ||
      !/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(input.dataUri.trim())
    ) {
      throw new ImageAssetGateError(
        "IMAGE_ASSET_EXTERNAL_URL",
        `image ${JSON.stringify(input.id)} payload must be a self-contained data:image/(png|jpeg|gif|webp);base64,... URI.`,
      );
    }
    const resolvedHash =
      input.hash === undefined
        ? contentAddressOf(input.dataUri)
        : assertImageCasAddress(input.hash);
    if (byHash.has(resolvedHash)) {
      throw new ImageAssetGateError(
        "IMAGE_ASSET_INVALID_ENTRY",
        `image address is registered twice.`,
      );
    }
    const entry: ImageAssetEntry = Object.freeze({
      id: input.id,
      hash: resolvedHash,
      reviewed: true,
      dataUri: input.dataUri,
    });
    byHash.set(entry.hash, entry);
    order.push(entry);
  }
  const frozen = Object.freeze([...order]);
  return Object.freeze({
    lookup: (hash: string): ImageAssetEntry | null => byHash.get(hash) ?? null,
    require(hash: string): ImageAssetEntry {
      const entry = byHash.get(hash);
      if (entry === undefined) {
        throw new ImageAssetGateError(
          "IMAGE_ASSET_NOT_REGISTERED",
          `no reviewed image is registered at ${JSON.stringify(hash)}; the gate is fail-closed.`,
        );
      }
      return entry;
    },
    has: (hash: string): boolean => byHash.has(hash),
    hashes: (): readonly string[] => Object.freeze(frozen.map((e) => e.hash)),
    entries: (): readonly ImageAssetEntry[] => frozen,
  });
}

/** Resolve an image reference: validate the address, then require it. */
export function resolveImageAsset(
  registry: ImageAssetRegistry,
  reference: unknown,
): ImageAssetEntry {
  return registry.require(assertImageCasAddress(reference));
}
