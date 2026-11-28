// FP37-content-component-pack-v1 — the reviewed image asset registry.
//
// The `content.image` component places a CAS asset reference. These are the ONLY
// images it may place: each is authored/reviewed here (host code), hash-locked by
// the image gate, and looked up by content address at render time. No
// model-supplied URL or path is ever admitted (I-7).
import { createImageAssetRegistry } from "./image-asset-gate.js";

// Both assets are VALID 2×2 PNGs (the FP37 originals embedded a truncated deflate
// stream and decoded to nothing; FP48 S0 found it and node §6 item 5 requires a
// valid PNG). `checker` is solid red, `tile` is solid blue, so an image-layer
// pixel assertion can look for the dominant channel.

/** A valid, self-contained 2×2 solid-red PNG. */
export const FP37_CHECKER_DATA_URI =
  "data:image/png;base64," +
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII=";

/** A valid, self-contained 2×2 solid-blue PNG, so a parameter change can pick it. */
export const FP37_TILE_DATA_URI =
  "data:image/png;base64," +
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEElEQVR4nGNgYPj/H4KhDAA/0gf5tBJPzQAAAABJRU5ErkJggg==";

/** The reviewed image entries, in registration order. */
export const FP37_IMAGE_ASSET_INPUTS = [
  { id: "checker", dataUri: FP37_CHECKER_DATA_URI, reviewed: true },
  { id: "tile", dataUri: FP37_TILE_DATA_URI, reviewed: true },
] as const;

/** The frozen, hash-locked image registry the image component consumes. */
export const FP37_IMAGE_REGISTRY = createImageAssetRegistry(FP37_IMAGE_ASSET_INPUTS);

/** The registered CAS address of the checker image (for fixtures/tests). */
export const FP37_CHECKER_HASH = FP37_IMAGE_REGISTRY.hashes()[0] as string;
/** The registered CAS address of the tile image (for fixtures/tests). */
export const FP37_TILE_HASH = FP37_IMAGE_REGISTRY.hashes()[1] as string;
