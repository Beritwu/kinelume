// M3-01 Blender Cycles Renderer — content-addressing helpers.
//
// Rendered bytes never cross the Core boundary (AI-05/AI-18); the adapter emits
// only the canonical `sha256:<64 hex>` reference form frozen by
// ARCHITECTURE.md §2.3 AI-11 and reused by the N05-01 `ContentHash`.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { ContentHash } from "@motion/core/renderer-adapter";

/** Compute the canonical `sha256:<hex>` content hash of a byte buffer. */
export function sha256OfBuffer(bytes: Uint8Array): ContentHash {
  const digest = createHash("sha256").update(bytes).digest("hex");
  return `sha256:${digest}`;
}

/** Read a file and return its canonical `sha256:<hex>` content hash. */
export async function sha256OfFile(path: string): Promise<ContentHash> {
  return sha256OfBuffer(await readFile(path));
}

/**
 * Derive the integer Cycles seed for one frame from the explicit adapter seed.
 *
 * The explicit `AdapterSeed` is a string or number (N04-02), while Cycles takes
 * a non-negative 32-bit integer. Hashing `blender:<seed>:<frame>` keeps the
 * mapping a pure function of the caller's seed and the frame index, so a frame
 * rendered in any order receives the same Cycles seed.
 */
export function deriveCyclesSeed(seed: string | number, frame: number): number {
  const digest = createHash("sha256")
    .update(`blender:${String(seed)}:${String(frame)}`)
    .digest();
  return digest.readUInt32BE(0) % 2_147_483_647;
}
