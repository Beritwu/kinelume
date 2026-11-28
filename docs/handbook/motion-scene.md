# Motion Scene (`motion.scene`, FP52 + FP53 + Scene Studio)

> Loaded on demand. Part of the [Master Handbook](./README.md). Source of truth:
> `packages/core/src/motion-scene/` (the closed version-1 types and limits, the
> pure validator, the frame-pure evaluator), `packages/core/src/scene-studio/`
> (atomic edit ops, diff, 3-way merge, guarded undo/redo, stage geometry), and
> the facade write/read path in `packages/core/src/agent-facade/facade.ts`.

A Motion Scene is a **pure-data, typed, versioned document** that gives a shot
addressable layers with parent transforms and keyframed motion. It is carried by
the **existing** `update_shot` tool as one closed `motion.scene` invocation —
there is **no new model-visible tool** and **no new shot field** (AI-04/AI-07).
The model supplies data only: a Scene never accepts code, HTML, a script, a URL,
a filesystem path or an expression (I-1, I-2, I-9).

> **CAS Reachability GC (`FP53`) is active.** Replaced Scenes and aborted writes
> are positively recognized and collected after the 7-day grace window via the
> host-only collector documented in [cas-gc.md](./cas-gc.md).

## 1. What a Scene is

- Layers are `shape` (`rect` or `ellipse`) or `text`; a text font must come from
  the fixed host whitelist by name (`Arial`, `Segoe UI`, `Consolas`, `Georgia`,
  `Verdana`).
- Array order is **z-order** (later layers draw over earlier ones).
- Each layer has five transform tracks — `position`, `scale`, `rotation`,
  `anchor`, `opacity` — each either `static` or `keyframes`.
- A keyframe's `interp` is one of `hold`, `linear`, `bezier` or `spring`.
  `bezier` carries After-Effects-style `outSpeed` / `outInfluence` / `inSpeed` /
  `inInfluence` handles; `spring` carries `stiffness`, `damping`, `mass`.
- Effects are ordered: `blur`, `drop-shadow`, `glow` (with color tinting).
- A `matte` (`alpha` or `alphaInverted`) names a **source layer id**; the source
  layer is hidden and masks the target.
- `parent` links a layer to another layer; the child origin is the parent anchor.
  Parent chains must be acyclic.
- The Scene's `fps` must equal the project composition fps, and the `main`
  composition's `durationFrames`, `width` and `height` must equal the shot and
  the composition.
- **L1 Host Coexistence**: Inside the single Remotion host, `motion.scene`
  mounts in the unified `contentLayers` stack at `zIndex: 0` (after any `zIndex: 0`
  `content.*`/`vcg.*` layers), so `vcg.*` backdrops (`zIndex < 0`) draw behind
  the Scene, `vcg.*`/`content.*` foregrounds (`zIndex > 0`) draw above it,
  `camera.move` transforms the unified stack together, and `transition` plus
  `caption.burn-in` (`narration.speak`) composite cleanly on top.

## 2. Document form

Send the whole Scene as the `params` of one `motion.scene` invocation. The
document lives in `params` (never inline in any other field). Write the document
form; afterwards the shot stores only a marker (section 5).

```json
{
  "shotId": "proj:shot-1",
  "patch": {
    "capability": [
      {
        "capabilityId": "motion.scene",
        "version": "1",
        "params": {
          "sceneVersion": "1",
          "fps": 30,
          "nextLayerSeq": 4,
          "compositions": {
            "main": {
              "width": 1920,
              "height": 1080,
              "durationFrames": 90,
              "layers": [
                {
                  "layerId": "bg",
                  "kind": "shape",
                  "inFrame": 0,
                  "outFrame": 90,
                  "transform": { "position": { "kind": "static", "value": [0, 0] } },
                  "effects": [],
                  "source": { "shape": "rect", "w": 1920, "h": 1080, "fill": "#101010" }
                },
                {
                  "layerId": "card",
                  "kind": "shape",
                  "parent": "bg",
                  "inFrame": 0,
                  "outFrame": 90,
                  "transform": {
                    "position": {
                      "kind": "keyframes",
                      "keys": [
                        {
                          "keyId": "p1",
                          "frame": 0,
                          "value": [100, 100],
                          "interp": "bezier",
                          "bezier": { "outSpeed": [0, 0], "outInfluence": 100 }
                        },
                        { "keyId": "p2", "frame": 40, "value": [700, 400], "interp": "linear" },
                        {
                          "keyId": "p3",
                          "frame": 89,
                          "value": [1200, 600],
                          "interp": "spring",
                          "spring": { "stiffness": 100, "damping": 12, "mass": 1 }
                        }
                      ]
                    },
                    "anchor": { "kind": "static", "value": [100, 60] }
                  },
                  "effects": [],
                  "source": { "shape": "rect", "w": 200, "h": 120, "fill": "#e0a030", "radius": 8 }
                }
              ]
            }
          }
        }
      }
    ]
  }
}
```

On success the write validates the document, writes its canonical bytes to CAS
and, **in the same transaction as the shot update**, binds that Scene to the shot
at the exact head revision.

## 3. Reference form (editing another capability)

`update_shot.patch.capability` **replaces the whole capability array**. So a patch
that changes another invocation would drop the `motion.scene` invocation unless
you re-send the whole Scene. To avoid re-sending the (up to 256 KiB) document,
re-send the **reference form** instead:

```json
{
  "capabilityId": "motion.scene",
  "version": "1",
  "params": { "kind": "scene-ref", "sceneRef": "sha256:<64 lowercase hex>" }
}
```

The reference form is accepted **only** when the referenced `sceneRef` is already
bound to this shot at the exact head revision, or (as an explicit rebind) at any
earlier revision of the same shot. Otherwise it is refused
(`motion-scene-binding-missing`) and nothing is written.

## 4. Whole-document replacement, stable ids, and 3-way Studio merge

- Model editing is **whole-document replacement** through `update_shot`: send the
  complete Scene again (document form) or the reference form.
- Precision comes from **stable ids** (`layerId`, `keyId`, `effectId`): keeping
  existing ids stable allows the host's **3-way AI landing merge**
  (`ACR-SCENE-STUDIO-001`) to preserve intermediate human edits made in the
  Bidirectional Scene Studio on fields the model did not change, while applying
  the model's new edits (`prefer: "mine"` on fields both sides changed, recorded
  in `overridden`).
- A shot carries **at most one** `motion.scene` invocation; a second one is
  refused (`MOTION_SCENE_DUPLICATE`).

## 5. What the model reads back (Q10 = A)

The existing shot read (`list_shots`) returns **only the marker**, never the
Scene body:

```json
{ "kind": "scene-ref", "sceneRef": "sha256:<64 hex>", "sceneBytes": 1234, "sceneVersion": "1" }
```

## 6. Size cap and limits

- A Scene's **canonical JSON is capped at 256 KiB** (262144 bytes). The cap is
  checked against the canonical bytes **before** parsing; an oversize payload is
  refused (`scene-too-large`) and nothing is written.
- Other policy limits: at most 200 layers, 500 keyframes per track, 20 000
  keyframes total, 8 effects per layer, 36 000 frames, 4096 px dimensions.

## 7. Typed refusals (nothing is persisted on a refusal)

An invalid Scene is refused **before** any write with a typed JSON-pointer path;
no capability row, no binding row and no CAS bytes are written.

| Code                | Meaning                                                                      |
| ------------------- | ---------------------------------------------------------------------------- |
| `unknown-field`     | an unknown key at any nesting level (closed key sets everywhere)             |
| `unknown-layer`     | an unknown layer kind / shape kind                                           |
| `parent-cycle`      | a self parent or a parent cycle                                              |
| `bad-time-window`   | `0 <= in < out <= durationFrames` violated, or non-integer / negative frames |
| `scene-too-large`   | canonical JSON over the 256 KiB cap (checked before parsing)                 |
| `duplicate-id`      | a repeated `layerId` or `keyId`                                              |
| `keyframe-order`    | keyframes not strictly ascending by frame                                    |
| `unsafe-value`      | NaN/infinite numbers, a CSS-injection colour or a font outside the whitelist |
| `asset-ref-invalid` | an asset/`sha256:` reference used where none is allowed (version 1 has none) |
| `bad-scene`         | any other structural violation                                               |

**Binding / delivery refusals** (`MotionSceneDeliveryError`):
`motion-scene-no-head-revision`, `motion-scene-binding-missing`,
`motion-scene-binding-mismatch`, `motion-scene-bytes-unavailable`,
`motion-scene-host-unavailable`.

**Facade prefix refusals**: `MOTION_SCENE_DUPLICATE`, `MOTION_SCENE_VERSION`,
`MOTION_SCENE_INVALID`, `MOTION_SCENE_FPS`, `MOTION_SCENE_DURATION`,
`MOTION_SCENE_SIZE`, `MOTION_SCENE_REF_INVALID`. A `motion.scene` shot bound to
a document other than the current host document is refused at render with
`content-host-document-required`.

# 在 Scene Studio 编辑素材轨

在 Scene Studio 的 Layer Tree 选择本地图片、MP4、WebM 或 PCM16 WAV，填写素材授权信息并点 **Import media**。也可以粘贴同一项目已经入库的素材哈希。以帧为单位填写 Start、End 和轨道号，然后点 **Add clip**。End 是第一个不播放的帧。

选中素材层后，**Trim to range** 保留指定区间，**Split at playhead** 在播放头处分割，**Set speed** 调整播放速度，**Move clip** 同时设置起始帧和轨道。操作进入 Scene Studio 原有的撤销、重做和版本冲突流程。音频使用独立 WAV 轨，视频画面按静音素材处理。单场景载入的不同媒体文件合计最多 32 MiB。

这些命令参考了 OpenMotion 的轨道编辑与速度换算，底层使用 Video Master 自己的场景文档和 Remotion 渲染器。[轨道命令](https://github.com/nexu-io/openmotion/blob/4698dc2c3d601053ed2ed6db66582e01217237e9/packages/edit-core/timeline-commands.ts) · [速度换算](https://github.com/nexu-io/openmotion/blob/4698dc2c3d601053ed2ed6db66582e01217237e9/packages/edit-core/clip-speed.ts)
