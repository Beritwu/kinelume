#!/usr/bin/env node
// Renders a deterministic 4-shot code-walkthrough benchmark through the real
// native Chrome CDP pipeline so every upgrade stage (0..4) can be compared
// visually and numerically against the exact same baseline.
//
// Usage:
//   node --experimental-transform-types --import ./e2e/repair-path/register-ts-loader.mjs \
//     scripts/render-code-baseline.mjs <out-dir>

import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  CONTENT_COMPONENT_VERSION,
  createEffectModuleRegistry,
  resolveCapabilityEffects,
} from "../packages/core/src/index.ts";
import {
  createDefaultNativeHostDocument,
  createNativeCapabilityEffectModule,
  createNativeRendererAdapter,
  nativeStillOutputPath,
  readDefaultNativeHostDocumentSource,
  sha256OfFile,
  validateNativeCompositionDocument,
} from "../packages/renderer-native/src/index.ts";

const outDir = resolve(process.argv[2] ?? "docs/evidence/stage-0-baseline");
mkdirSync(outDir, { recursive: true });

const CONFIG = { fps: 30, width: 1280, height: 720, durationInFrames: 180 };
const SEED = 42;

const V1_CODE = [
  "export function createMemoCache<K, V>(maxEntries = 128) {",
  "  const store = new Map<K, V>();",
  "  return {",
  "    get(key: K): V | undefined {",
  "      const hit = store.get(key);",
  "      if (hit !== undefined) {",
  "        store.delete(key);",
  "        store.set(key, hit);",
  "      }",
  "      return hit;",
  "    },",
  "  };",
  "}",
].join("\n");

const SHOTS = [
  {
    id: "01-code-typing",
    frame: 110,
    invocations: [
      {
        capabilityId: "content.code",
        version: CONTENT_COMPONENT_VERSION,
        params: {
          width: CONFIG.width,
          height: CONFIG.height,
          language: "typescript",
          source: V1_CODE,
          mode: "typing",
          highlight: [{ startLine: 5, endLine: 8 }],
          typingRate: 3,
          fontSize: 22,
        },
      },
      {
        capabilityId: "camera.move",
        version: "1.0.0",
        params: { motion: "zoom-in", amount: 0.12 },
      },
    ],
  },
  {
    id: "02-code-highlight-wipe",
    frame: 165,
    invocations: [
      {
        capabilityId: "content.code",
        version: CONTENT_COMPONENT_VERSION,
        params: {
          width: CONFIG.width,
          height: CONFIG.height,
          language: "typescript",
          source: V1_CODE,
          mode: "plain",
          highlight: [{ startLine: 5, endLine: 8 }],
          fontSize: 22,
        },
      },
      {
        capabilityId: "transition",
        version: "1.0.0",
        params: { style: "wipe", durationFrames: 30 },
      },
    ],
  },
  {
    id: "03-code-diff-slide",
    frame: 90,
    invocations: [
      {
        capabilityId: "content.code",
        version: CONTENT_COMPONENT_VERSION,
        params: {
          width: CONFIG.width,
          height: CONFIG.height,
          language: "typescript",
          source: V1_CODE,
          mode: "diff",
          fontSize: 22,
          diff: [
            { kind: "context", text: "export function createMemoCache<K, V>(maxEntries = 128) {" },
            { kind: "remove", text: "  const store = new Map<K, V>();" },
            { kind: "add", text: "  const store = new Map<K, { value: V; exp: number }>();" },
            { kind: "context", text: "  return {" },
            { kind: "add", text: "    set(key: K, value: V, ttlMs = 60_000) {" },
            { kind: "add", text: "      store.set(key, { value, exp: now + ttlMs });" },
            { kind: "add", text: "    }," },
            { kind: "context", text: "  };" },
            { kind: "context", text: "}" },
          ],
        },
      },
    ],
  },
  {
    id: "04-terminal-replay",
    frame: 120,
    invocations: [
      {
        capabilityId: "content.terminal",
        version: CONTENT_COMPONENT_VERSION,
        params: {
          width: CONFIG.width,
          height: CONFIG.height,
          prompt: "video-master $",
          typingRate: 4,
          fontSize: 20,
          entries: [
            {
              command: "pnpm --filter @motion/core test memo-cache",
              output:
                "✓ cache evicts oldest entry at maxEntries (3ms)\n✓ expired TTL entries miss deterministically (2ms)\nTest Files  1 passed (1) · Tests  2 passed (2)",
              exitCode: 0,
            },
          ],
        },
      },
    ],
  },
];

const effectRegistry = createEffectModuleRegistry([
  createNativeCapabilityEffectModule({ bindingId: "remotion" }),
]);
const workRoot = mkdtempSync(join(tmpdir(), "vm-stage0-baseline-"));

try {
  const docBytes = readDefaultNativeHostDocumentSource();
  validateNativeCompositionDocument(docBytes, { version: "1" });
  const rendersRoot = join(workRoot, "renders");
  mkdirSync(rendersRoot, { recursive: true });
  const adapter = createNativeRendererAdapter({
    outputRoot: rendersRoot,
    document: createDefaultNativeHostDocument(),
  });

  const results = [];
  for (const shot of SHOTS) {
    const invocations = shot.invocations.map((inv) => ({
      ...inv,
      time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
    }));
    const resolved = resolveCapabilityEffects({
      bindingId: "remotion",
      registry: effectRegistry,
      invocations,
    });
    const outPath = join(outDir, `${shot.id}.png`);
    await adapter.renderStill(shot.frame, {
      config: CONFIG,
      seed: SEED,
      effectInputProps: resolved.inputProps,
    });
    const tempOut = nativeStillOutputPath(rendersRoot, shot.frame);
    copyFileSync(tempOut, outPath);
    const hash = await sha256OfFile(outPath);
    results.push({ id: shot.id, frame: shot.frame, file: `${shot.id}.png`, sha256: hash });
    console.log(`[baseline] ${shot.id} @f${shot.frame} -> ${hash.slice(0, 19)}...`);
  }

  writeFileSync(
    join(outDir, "manifest.json"),
    JSON.stringify(
      { generatedAt: new Date().toISOString(), config: CONFIG, seed: SEED, shots: results },
      null,
      2,
    ) + "\n",
  );
  console.log(`[baseline] wrote ${results.length} frames to ${outDir}`);
} finally {
  rmSync(workRoot, { recursive: true, force: true });
}
