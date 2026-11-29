/**
 * Reproducible edit proof for the Kinelume intro.
 *
 * Run from the repository root:
 * node --experimental-transform-types --import ./e2e/repair-path/register-ts-loader.mjs \
 *   examples/kinelume-intro/proof-edit.mjs
 *
 * This is an authored example, not a recording of a user's mouse movement or
 * an external model invocation. The human-side layout operations and the
 * agent-authored text patch run through Kinelume's real, unmodified core.
 * The generated Workbench uses the production UI and a read-only local host
 * that supplies the resulting scene snapshots. It has no persisted server
 * journal and deliberately reports zero persisted revisions.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { applyOps } from "../../packages/core/src/scene-studio/ops/apply.ts";
import { threeWayMerge } from "../../packages/core/src/scene-studio/merge/merge.ts";
import {
  evaluate,
  validateMotionSceneValue,
} from "../../packages/core/src/scene-studio/fp52.ts";
import {
  buildDirectorResourceDocument,
} from "../../apps/mcp-app/src/workbench/director.ts";

const directory = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(directory, "../..");
const out = path.join(directory, "proof");
await mkdir(out, { recursive: true });

const durationFrames = 300;
const staticTrack = (value) => ({ kind: "static", value });
const shape = (layerId, x, y, source, extra = {}) => ({
  layerId,
  kind: "shape",
  inFrame: 0,
  outFrame: durationFrames,
  transform: { position: staticTrack([x, y]) },
  effects: [],
  source,
  ...extra,
});
const text = (layerId, x, y, value, fontSize, fill, extra = {}) => ({
  layerId,
  kind: "text",
  inFrame: 0,
  outFrame: durationFrames,
  transform: { position: staticTrack([x, y]) },
  effects: [],
  source: {
    text: value,
    fontSize,
    fontFamily: "Arial",
    fontWeight: 400,
    fill,
  },
  ...extra,
});

// This is the editable scene that the film and the live proof both consume.
// The title is last so the unmodified Workbench selects it when loading.
const base = validateMotionSceneValue({
  sceneVersion: "1",
  fps: 30,
  nextLayerSeq: 18,
  compositions: {
    main: {
      width: 1280,
      height: 720,
      durationFrames,
      layers: [
        shape("background", 0, 0, { shape: "rect", w: 1280, h: 720, fill: "#101216" }),
        shape("top_rule", 84, 92, { shape: "rect", w: 1112, h: 1, fill: "#42454a" }),
        text("brand", 84, 42, "KINELUME", 24, "#f2f0e9", {
          source: { text: "KINELUME", fontSize: 24, fontFamily: "Arial", fontWeight: 700, fill: "#f2f0e9" },
        }),
        text("eyebrow", 84, 150, "OPEN SOURCE. OPEN ENDED.", 18, "#a6a5a1"),
        shape("orbit", 812, 187, { shape: "ellipse", w: 316, h: 316, fill: "#101216", stroke: "#626463", strokeWidth: 1 }),
        shape("orb", 844, 219, { shape: "ellipse", w: 252, h: 252, fill: "#f76b48" }),
        shape("accent", 988, 174, { shape: "rect", w: 138, h: 138, fill: "#d5c5f5", radius: 12 }, {
          transform: { position: staticTrack([988, 174]), rotation: staticTrack(14) },
        }),
        shape("small_orb", 803, 422, { shape: "ellipse", w: 60, h: 60, fill: "#e7e8df" }),
        shape("orbit_dot", 1122, 333, { shape: "ellipse", w: 14, h: 14, fill: "#e7e8df" }),
        text("graphic_caption", 855, 542, "BUILT TO KEEP MOVING", 16, "#a6a5a1"),
        shape("bottom_rule", 84, 604, { shape: "rect", w: 1112, h: 1, fill: "#42454a" }),
        text("footer", 84, 630, "An editable scene. Every layer is yours.", 18, "#a6a5a1"),
        text("page", 1150, 630, "01", 18, "#f2f0e9"),
        text("subtitle", 88, 366, "An open source motion studio.", 28, "#bdbeb9"),
        text("title", 84, 236, "Make it move.", 84, "#f2f0e9", {
          source: { text: "Make it move.", fontSize: 84, fontFamily: "Arial", fontWeight: 700, fill: "#f2f0e9" },
        }),
      ],
    },
  },
}).scene;

const humanOps = [
  { t: "track.setStatic", comp: "main", layerId: "title", prop: "position", value: [84, 196] },
  { t: "track.setStatic", comp: "main", layerId: "subtitle", prop: "position", value: [88, 326] },
  { t: "track.setStatic", comp: "main", layerId: "accent", prop: "position", value: [1018, 150] },
  { t: "track.setStatic", comp: "main", layerId: "accent", prop: "rotation", value: -8 },
];
const aiOps = [
  { t: "field.set", comp: "main", layerId: "title", path: "source.text", to: "Make it yours." },
  { t: "field.set", comp: "main", layerId: "subtitle", path: "source.text", to: "Create. Refine. Keep editing." },
];

const humanResult = applyOps(base, humanOps, { strict: true });
const before = humanResult.scene;
// The patch is deliberately based on the older base, not the edited head.
const aiResult = applyOps(base, aiOps, { strict: true });
const ai = aiResult.scene;
const mergeResult = threeWayMerge(base, before, ai, { prefer: "report", validate: true });
const after = validateMotionSceneValue(mergeResult.merged).scene;

const layer = (scene, id) => scene.compositions.main.layers.find((entry) => entry.layerId === id);
const sha = (value) => createHash("sha256").update(value).digest("hex");
const sceneSha = (scene) => sha(validateMotionSceneValue(scene).canonicalBytes);
const hashes = Object.fromEntries(Object.entries({ base, before, ai, after }).map(([key, scene]) => [key, `sha256:${sceneSha(scene)}`]));
const changedPaths = (left, right, prefix = "") => {
  if (JSON.stringify(left) === JSON.stringify(right)) return [];
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return [prefix];
  if (Array.isArray(left) && Array.isArray(right) && left.length !== right.length) return [prefix];
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].flatMap((key) => changedPaths(left[key], right[key], prefix ? `${prefix}.${key}` : key));
};
const pathsChangedByMerge = changedPaths(before, after);
const expectedPaths = [
  `compositions.main.layers.${before.compositions.main.layers.findIndex((entry) => entry.layerId === "subtitle")}.source.text`,
  `compositions.main.layers.${before.compositions.main.layers.findIndex((entry) => entry.layerId === "title")}.source.text`,
].sort();
assert.deepEqual(pathsChangedByMerge.sort(), expectedPaths);
assert.deepEqual(layer(after, "title").transform.position.value, [84, 196]);
assert.deepEqual(layer(after, "subtitle").transform.position.value, [88, 326]);
assert.deepEqual(layer(after, "accent").transform.position.value, [1018, 150]);
assert.equal(layer(after, "accent").transform.rotation.value, -8);
assert.equal(layer(after, "title").source.text, "Make it yours.");
assert.equal(layer(after, "subtitle").source.text, "Create. Refine. Keep editing.");
assert.equal(mergeResult.conflicts.length, 0);
assert.equal(mergeResult.overridden.length, 0);

const beforeTree = evaluate(before, "main", 90);
const afterTree = evaluate(after, "main", 90);
assert.deepEqual(beforeTree.layers.map((entry) => entry.matrix), afterTree.layers.map((entry) => entry.matrix));
const sourceFiles = [
  "examples/kinelume-intro/proof-edit.mjs",
  "packages/core/src/scene-studio/ops/apply.ts",
  "packages/core/src/scene-studio/merge/merge.ts",
  "packages/core/src/motion-scene/evaluate.ts",
  "apps/mcp-app/src/workbench/director.ts",
  "apps/mcp-app/src/workbench/generated/studio-client-runtime.ts",
];
const sourceHashes = Object.fromEntries(await Promise.all(sourceFiles.map(async (file) => [file, `sha256:${sha(await readFile(path.join(root, file)))}`])));
let repositoryCommit = null;
try { repositoryCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(); } catch {}

const evidence = {
  schemaVersion: 1,
  example: "kinelume-intro",
  composition: { id: "main", width: 1280, height: 720, fps: 30, durationFrames },
  provenance: {
    kind: "executed-core-edit-proof",
    repositoryCommit,
    sourceHashes,
    humanAction: "Authored layout operations executed with production applyOps; not a recording of mouse input.",
    aiAction: "Agent-authored copy-only patch executed with production applyOps; no external model API was called.",
    merge: "Production threeWayMerge(base, humanEditedHead, aiVersion, { prefer: 'report', validate: true }).",
    workbench: "Unmodified production Workbench HTML/CSS/controller, served by a read-only local replay host. The scenes are real merge inputs/outputs; there is no persisted server journal.",
  },
  files: { base: "base.json", before: "before.json", ai: "ai.json", after: "after.json" },
  hashes,
  humanOps,
  humanRecords: humanResult.recs,
  aiOps,
  aiRecords: aiResult.recs,
  merge: { conflicts: mergeResult.conflicts, overridden: mergeResult.overridden, changedPaths: pathsChangedByMerge },
  result: {
    title: { layerId: "title", before: "Make it move.", after: "Make it yours.", basePosition: [84, 236], humanPosition: [84, 196], mergedPosition: layer(after, "title").transform.position.value },
    subtitle: { layerId: "subtitle", before: "An open source motion studio.", after: "Create. Refine. Keep editing.", mergedPosition: layer(after, "subtitle").transform.position.value },
    accent: { layerId: "accent", mergedPosition: layer(after, "accent").transform.position.value, mergedRotation: layer(after, "accent").transform.rotation.value },
    onlyCopyChanged: true,
    humanLayoutPreserved: true,
    allEvaluatedMatricesUnchanged: true,
    validated: true,
  },
};

const writeJson = async (name, value) => writeFile(path.join(out, name), `${JSON.stringify(value, null, 2)}\n`);
for (const [name, scene] of Object.entries({ base, before, ai, after })) await writeJson(`${name}.json`, scene);
await writeJson("before.render-tree.json", beforeTree);
await writeJson("after.render-tree.json", afterTree);
await writeJson("evidence.json", evidence);

const safeScriptJson = (value) => JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
const payloadFor = (name, scene) => ({
  ok: true,
  projectId: "kinelume-intro-local-proof",
  headRevisionId: `local-${name}-${sceneSha(scene).slice(0, 8)}`,
  composition: { width: 1280, height: 720, fps: 30, durationInFrames: durationFrames },
  shots: [{ id: "edit-proof", label: "Kinelume intro · local edit proof", startFrame: 0, durationFrames, hasMotionScene: true }],
  shotId: "edit-proof",
  shotDurationFrames: durationFrames,
  sceneRef: hashes[name],
  scene,
  frame: 90,
  renderTree: evaluate(scene, "main", 90),
  canUndo: false,
  canRedo: false,
  journal: [],
});

const payloads = { before: payloadFor("before", before), after: payloadFor("after", after) };
const projectionFor = (name) => ({
  revision: payloads[name].headRevisionId,
  status: {
    projectId: "kinelume-intro-local-proof",
    headRevisionId: payloads[name].headRevisionId,
    revisionCount: 0,
    shotCount: 1,
    // This local host exposes no model-visible tool surface.
    toolCount: 0,
    adapterCount: 0,
    previewAvailable: false,
  },
  shots: [{ id: "edit-proof", label: "Kinelume intro · local edit proof", order: 0, startFrame: 0, durationFrames, rendererId: "motion.scene", capabilityCount: 1 }],
  evidence: [],
  findings: [],
  stylePacks: [],
  revisionHistory: [],
});

function buildReplayHost(name) {
  const projection = projectionFor(name);
  const view = buildDirectorResourceDocument({
    nonce: `kinelume-proof-${sceneSha(payloads[name].scene).slice(0, 24)}`,
    title: "Kinelume · production Workbench proof",
    projection,
  });
  assert.equal(view.runtimeCount, 1);
  assert.equal(view.nestedIframeCount, 0);
  // The outer document is the MCP host. The embedded app remains the exact
  // production document: one runtime, no nested frames, unchanged controller.
  // This adapter only answers reads. Unsupported writes return explicit errors.
  const script = `
const snapshot = ${safeScriptJson(payloads[name])};
const projection = ${safeScriptJson(projection)};
const view = ${safeScriptJson(view.html)};
const frame = document.getElementById('workbench');
window.__KINELUME_PROOF__ = { state: ${safeScriptJson(name)}, snapshot, ready: false, transport: 'read-only-local-replay', modelApiCalls: 0, persistedRevisions: 0 };
const reply = (source, id, result, error) => source.postMessage(error ? {jsonrpc:'2.0',id,error} : {jsonrpc:'2.0',id,result}, '*');
const result = data => ({ content: [{type:'text',text:JSON.stringify(data)}] });
window.addEventListener('message', event => {
  if (event.source !== frame.contentWindow) return;
  const request = event.data;
  if (!request || request.jsonrpc !== '2.0' || request.id === undefined) return;
  if (request.method === 'ui/initialize') return reply(event.source, request.id, { protocolVersion:'2025-06-18', hostInfo:{name:'Kinelume local evidence replay',version:'1'}, hostCapabilities:{} });
  if (request.method !== 'tools/call') return reply(event.source, request.id, undefined, {code:-32601,message:'The local proof host supports read-only scene replay.'});
  if (request.params.name === 'ui_scene_get') return reply(event.source, request.id, result(snapshot));
  if (request.params.name === 'ui_get_projection') return reply(event.source, request.id, result(projection));
  if (request.params.name === 'ui_scene_frame') return reply(event.source, request.id, undefined, {code:-32601,message:'This replay includes real core scene data. A running production server is required for an authoritative frame check.'});
  return reply(event.source, request.id, undefined, {code:-32601,message:'Read-only evidence replay. Run the production app to persist edits.'});
});
frame.addEventListener('load', async () => {
  const doc = frame.contentDocument;
  const app = frame.contentWindow.__MOTION_MCP_APP_VIEW__;
  if (!app?.studio) return;
  await app.studio.openStudio();
  const zoom = doc.getElementById('studio-zoom-select');
  zoom.value = '0.5';
  zoom.dispatchEvent(new frame.contentWindow.Event('change', {bubbles:true}));
  const scrubber = doc.getElementById('studio-frame-scrubber');
  scrubber.value = '90';
  scrubber.dispatchEvent(new frame.contentWindow.Event('input', {bubbles:true}));
  window.__KINELUME_PROOF__.ready = app.studio.getState().activeScene !== null;
  document.documentElement.dataset.proofReady = String(window.__KINELUME_PROOF__.ready);
});
frame.srcdoc = view;
`;
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Kinelume local proof · ${name}</title><style>html,body{margin:0;width:100%;height:100%;background:#090d16;color:#d7dbe4;font-family:Arial,sans-serif}body{display:flex;flex-direction:column}header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:10px 18px;border-bottom:1px solid #334155;font-size:12px;min-height:32px}header strong{color:#f4f1e8}header span{color:#a1acbd}iframe{border:0;display:block;width:100%;flex:1;min-height:0}</style></head><body><header><strong>KINELUME · ${name === "before" ? "HUMAN LAYOUT" : "COPY UPDATE + PRESERVED LAYOUT"}</strong><span>Local evidence replay · production Workbench UI · actual core merge · no external model call</span></header><iframe id="workbench" title="Production Kinelume Workbench"></iframe><script>${script}</script></body></html>\n`;
}

await writeFile(path.join(out, "workbench-before.html"), buildReplayHost("before"));
await writeFile(path.join(out, "workbench-after.html"), buildReplayHost("after"));
await writeJson("workbench-payloads.json", payloads);
await writeJson("ui-provenance.json", {
  renderer: "apps/mcp-app/src/workbench/director.ts#buildDirectorResourceDocument",
  controller: "apps/mcp-app/src/workbench/director.ts#buildDirectorBootstrapScript",
  sceneEvaluator: "packages/core/src/motion-scene/evaluate.ts#evaluate",
  sourceHashes,
  embeddedViewRuntimeCount: 1,
  embeddedViewNestedIframeCount: 0,
  hostTransport: "read-only local evidence replay",
  modelApiCalls: 0,
  persistedRevisions: 0,
  persistedJournalEntries: 0,
  screenshotViewport: { width: 1920, height: 1080 },
  readinessExpression: "window.__KINELUME_PROOF__.ready === true",
  stateExpression: "document.getElementById('workbench').contentWindow.__MOTION_MCP_APP_VIEW__.studio.getState()",
});

console.log(JSON.stringify({
  ok: true,
  directory: path.relative(root, out),
  changedPaths: pathsChangedByMerge,
  conflicts: mergeResult.conflicts.length,
  overridden: mergeResult.overridden.length,
  title: evidence.result.title,
  hashes,
  workbench: ["workbench-before.html", "workbench-after.html"],
}, null, 2));
