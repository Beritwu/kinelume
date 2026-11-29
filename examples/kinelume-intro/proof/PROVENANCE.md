# Kinelume intro: executed edit proof

This directory contains the inputs and outputs of a real, reproducible call to Kinelume's production edit and merge functions. The intro film and website use these scenes for their before/after comparison.

## What was executed

1. The example creates and validates a `MotionScene` with a 1280 × 720 composition, 30 fps and 300 frames.
2. `applyOps(base, humanOps, { strict: true })` moves the title and subtitle upward, and repositions and rotates the accent shape. Its output is `before.json`.
3. A copy-only patch is applied to the **older base**, using `applyOps(base, aiOps, { strict: true })`. Its output is `ai.json`.
4. `threeWayMerge(base, before, ai, { prefer: "report", validate: true })` merges the two edits. Its validated output is `after.json`.
5. `evaluate(scene, "main", 90)` evaluates both resulting scenes. The script checks that every evaluated transform matrix is unchanged by the copy update.

The layout operations and copy patch were authored for this example. They are not a recording of a user's mouse movement or an external model API invocation. The core operations and merge result are executed outputs, not invented result data.

## Data contract

| File | Meaning |
| --- | --- |
| `base.json` | Original validated scene, before either set of edits |
| `before.json` | Current head after the human-side layout operations |
| `ai.json` | Agent-authored copy change against the older base |
| `after.json` | Validated result returned by production `threeWayMerge` |
| `before.render-tree.json` | Production evaluator result at frame 90 before the copy merge |
| `after.render-tree.json` | Production evaluator result at frame 90 after the copy merge |
| `evidence.json` | Executed operations, operation records, merge diagnostics, assertions and source fingerprints |

The title layer has the stable ID `title`. Its text changes from **Make it move.** to **Make it yours.** The title position changes from `[84, 236]` in the base to `[84, 196]` in the human-side edit, and stays at `[84, 196]` after merging the copy update.

The subtitle layer, `subtitle`, changes from **An open source motion studio.** to **Create. Refine. Keep editing.** Its manually adjusted position remains `[88, 326]`.

The accent shape, `accent`, retains its adjusted position `[1018, 150]` and rotation `-8` degrees.

The script asserts that only the two `source.text` fields differ between `before.json` and `after.json`. The actual merge reports **zero conflicts** and **zero overridden fields**.

Scene hashes in `evidence.json` are hashes of the canonical bytes returned by `validateMotionSceneValue`, not hashes of the pretty-printed JSON files. Source fingerprints identify the exact core and example source files used, including uncommitted changes that the Git commit ID alone cannot identify.

## Production Workbench replay

`workbench-before.html` and `workbench-after.html` contain the production document from `apps/mcp-app/src/workbench/director.ts#buildDirectorResourceDocument`. Its HTML, CSS and client controller are used unchanged. Its embedded runtime evaluates and displays the corresponding real scene.

A small outer host supplies the saved scene through the same `ui_scene_get` message contract. This is a **read-only local replay**, clearly identified in the host header. It is not a connected MCP session. It reports zero persisted revisions, an empty server journal and no model-visible tools. Write requests and authoritative server frame checks return explicit errors instead of pretending to persist edits or produce a server rendering result.

`workbench-payloads.json` contains the exact read payloads. `ui-provenance.json` names the production render functions and source fingerprints.

The page is ready when `window.__KINELUME_PROOF__.ready === true`. Its production Scene Studio state is available through the existing diagnostic API:

```js
document.getElementById("workbench")
  .contentWindow.__MOTION_MCP_APP_VIEW__.studio.getState()
```

## Reproduce the proof

From the repository root, with workspace dependencies installed:

```sh
node --experimental-transform-types \
  --import ./e2e/repair-path/register-ts-loader.mjs \
  examples/kinelume-intro/proof-edit.mjs
```

This reruns the production functions, all assertions and the Workbench document generation. It does not need a model API or a running MCP server.

## Capture the real Workbench with Kinelume

`WorkbenchCapture.tsx` embeds the generated HTML without recreating any Workbench controls. Its native readiness hook waits for the actual Scene Studio, checks the loaded title and all 15 rendered layers, and waits for fonts and layout.

`capture-workbench.mjs` passes that component to `createNativeCdpRenderEngine().captureStill()`, using the same production rendering engine as the intro. A successful run writes `workbench-before.png`, `workbench.png` and `workbench-captures.json`, which records the source HTML hashes, PNG hashes, dimensions and renderer diagnostics.

```sh
MOTION_CHROME_BIN=/path/to/chrome \
  node --experimental-transform-types \
  --import ./e2e/repair-path/register-ts-loader.mjs \
  examples/kinelume-intro/proof/capture-workbench.mjs
```

The capture requires an execution environment that permits the production Chromium/CDP process. The existence of the HTML or capture script alone is not evidence that a screenshot was produced; use the generated capture manifest and PNGs to verify a completed capture.
