// Historical source-evaluation probe, not a renderer or product acceptance test.
// Usage: node vector-waves-probe.mjs /path/to/main-repo /path/to/assets-repo
// Node 22+ with TypeScript stripping, or Node 24. The exact blobs are checked.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [, , mainRoot, assetRoot] = process.argv;
if (!mainRoot || !assetRoot) {
  throw new Error("Pass the main repository root and assets repository root.");
}
const contractPath = resolve(mainRoot, "packages/core/src/vector-scene/contract.ts");
const assetPath = resolve(
  assetRoot,
  "packages/ai-animated-scenes/scene.claude-code-breakdance-windmill@1.0.0.json",
);
function assertBlob(path, expected) {
  const bytes = readFileSync(path);
  const actual = createHash("sha1")
    .update(Buffer.from(`blob ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
  assert.equal(actual, expected, "Historical source blob mismatch");
  return bytes;
}
const contractBlob = "e36d89a4dd8ee16912a50ce07721173875c1e0e1";
const assetBlob = "fc416087be6887cdda22c34fc6906373472e4cea";
assertBlob(contractPath, contractBlob);
const envelope = JSON.parse(assertBlob(assetPath, assetBlob).toString("utf8"));
const { validateVectorSceneData, evaluateNodeTransform } = await import(
  pathToFileURL(contractPath).href
);
const scene = envelope.payload.defaultParams.scene;
const nodes = [];
function walk(list) {
  for (const node of list) {
    nodes.push(node);
    walk(node.children ?? []);
  }
}
walk(scene.nodes);
const frames = [0, 18, 36, 72, 144];
const states = frames.map((frame) => ({
  frame,
  transforms: nodes.map((node) => ({ id: node.id, value: evaluateNodeTransform(node, frame) })),
}));
const validation = validateVectorSceneData(scene);
const result = {
  probe: "vector-waves-field-evaluation",
  mainRepository: "Beritwu/Beritwu-video-master-src",
  mainCommit: "ca619be40e2d16c34279cdba89ffc844a09c9ea1",
  contractBlob,
  assetRepository: "Beritwu/video-master-assets",
  assetCommit: "2c3da8dc86c866a48e8e83eb85f8244f599fe901",
  assetBlob,
  nodeVersion: process.version,
  packagePin: envelope.pin,
  validation,
  nodeCount: nodes.length,
  nodesWithWaves: nodes.filter((node) => node.waves !== undefined).length,
  nodesWithAnimate: nodes.filter((node) => node.animate !== undefined).length,
  frames,
  allTransformStatesIdentical: states.every(
    (state) => JSON.stringify(state.transforms) === JSON.stringify(states[0].transforms),
  ),
  states,
  scope: "Exact source evaluator and asset only. No renderer, video export, or visual QA.",
};
assert.equal(result.validation.valid, true);
assert.equal(result.nodeCount, 9);
assert.equal(result.nodesWithWaves, 4);
assert.equal(result.nodesWithAnimate, 0);
assert.equal(result.allTransformStatesIdentical, true);
process.stdout.write(JSON.stringify(result, null, 2) + "\n");
