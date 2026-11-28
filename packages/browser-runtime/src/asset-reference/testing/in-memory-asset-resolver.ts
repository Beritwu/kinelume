// Test fixture for N04-03 (see node doc §6.2). This in-memory mock resolver is
// provided for tests only; it is NOT a production asset resolver and is NOT
// re-exported from the public `./asset-reference` entry.
//
// The production resolver (reading bytes from the CAS, writing temp files) is
// explicitly out of scope for N04-03 (belongs to N02-04 and N04-05/N04-06).
import type { AssetReference, AssetResolver, AssetResolution } from "../contract.js";

/**
 * Distinct rejection for an unregistered reference, so a caller can tell
 * "not found" apart from a successful resolution (node doc §11 item 4).
 */
export class AssetNotFoundError extends Error {
  readonly contentHash: string;

  constructor(contentHash: string) {
    super(`No asset registered for content hash: ${contentHash}`);
    this.name = "AssetNotFoundError";
    this.contentHash = contentHash;
  }
}

/**
 * In-memory {@link AssetResolver} fixture backed by a fixed
 * `Map<contentHash, AssetResolution>`.
 */
export class InMemoryAssetResolver implements AssetResolver {
  readonly #assets: Map<string, AssetResolution>;

  constructor(assets: ReadonlyMap<string, AssetResolution> = new Map()) {
    this.#assets = new Map(assets);
  }

  register(contentHash: string, resolution: AssetResolution): void {
    this.#assets.set(contentHash, resolution);
  }

  resolve(ref: AssetReference): Promise<AssetResolution> {
    const resolution = this.#assets.get(ref.contentHash);
    if (resolution === undefined) {
      return Promise.reject(new AssetNotFoundError(ref.contentHash));
    }
    return Promise.resolve(resolution);
  }
}
