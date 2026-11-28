# `update_shot`

> Loaded on demand. Part of the [Master Handbook](../README.md). Group:
> project-lifecycle. Source of truth: `apps/mcp-server/src/tools/schemas/update-shot.ts`.

## Purpose

Update or remove one shot. This single tool folds the draft's `remove_shot`
into a discriminated `op` field: `patch` (default) changes fields, `remove`
deletes the shot. The two forms are mutually exclusive.

## Parameters

| Name     | Type   | Required                                                  | Domain              | Notes                                                                                          |
| -------- | ------ | --------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------- |
| `shotId` | string | yes                                                       | length ≥ 1          | The shot to update.                                                                            |
| `op`     | string | no                                                        | `patch` \| `remove` | Default `patch`.                                                                               |
| `patch`  | object | yes when `op` is `patch`; forbidden when `op` is `remove` | ≥ 1 property        | Fields: `order, time, renderer, capability, escapeHatch, acceptance, provenance, libraryItem`. |

```handbook-tool
{
  "name": "update_shot",
  "group": "project-lifecycle",
  "purpose": "Update or remove one shot via a discriminated op field; the two forms are mutually exclusive.",
  "params": [
    { "name": "shotId", "type": "string", "required": true, "minLength": 1 },
    { "name": "op", "type": "string", "required": false, "enum": ["patch", "remove"] },
    { "name": "patch", "type": "object", "required": false, "minProperties": 1, "properties": ["order", "time", "renderer", "capability", "escapeHatch", "acceptance", "provenance", "libraryItem"] }
  ]
}
```

## Applying an installed library pin (`patch.libraryItem`)

`patch.libraryItem` is a typed command request that applies one EXACT installed
library pin without the model re-authoring the underlying components:

```json
{
  "shotId": "shot-01",
  "op": "patch",
  "patch": {
    "libraryItem": {
      "pin": { "id": "workspace.demo", "version": "1.1.0", "digest": "sha256:<payload digest>" },
      "parameters": { "headline": "Project title" },
      "mode": "append",
      "targetGroupId": "grp-…",
      "template": "starter"
    }
  }
}
```

- `pin` is exactly the `{ id, version, digest }` returned by `find_recipe`; it is
  never parsed out of a description string.
- `parameters` are validated against the package's declared parameter slots.
- `mode`: `append` (default; preserves every existing group), `replace-group`
  (replaces only `targetGroupId`) or `replace-shot` (replaces the whole list).
- In P0, `libraryItem` must be the ONLY field in `patch`. There is no need to
  send the underlying `capability` array or any app-only `ui_*` call.
- Core stores the real invocations plus a versioned `libraryBindingRef`; the
  command object itself is never written into the shot document.
- A host may pass an `applicationToken` in `_meta`; a retried logical apply with
  the same token and request returns the original revision/group mapping instead
  of appending twice, and the same token with a different request is refused.

## Limits and quotas

- `op:"remove"` must not carry a `patch`; `op:"patch"` (or omitted) requires one.
- `id`/`projectId` are not accepted inside `patch`; the command layer rejects them.

## Common errors and corrective action

| Code                      | Corrective action                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `validation_failed`       | Fix the named field paths; `patch` must be present for `patch` and absent for `remove`. |
| `shot_not_found`          | Use `list_shots` to obtain a valid `shotId`.                                            |
| `facade-target-not-found` | The shot must belong to the session project.                                            |
| `stale-revision`          | Re-read the head and retry.                                                             |

## No-op writes (FP50-FIX-02)

A `patch` that changes nothing — the same values, or the same values in another
key order — is an idempotent no-op: the call succeeds, the result carries the
EXISTING head in `headRevisionId`, and no new revision is appended. Calling it
again does the same. A write that really changes the project still appends a
revision as before, and a stale session is still refused (`stale-revision`). The
`camera_move` and `transition` tools behave the same way when a call repeats
identical parameters.

Known open item: a write that returns the project to the content of an EARLIER
(non-head) revision is not yet specified. It can fail with an untyped database
error while the shot write is already persisted and the head stays behind. If an
`update_shot` call fails with an unexplained database error, call `list_shots`
to read the live state and continue from there; the specified behaviour is
tracked as FP50-FIX-02 Part B and is not available yet.

## Removal (in one transaction)

`op:"remove"` deletes the shot and everything that exists only because of it —
its renderer binding, capability invocations, escape hatch, acceptance links,
Shot-media bindings and its own acceptance-ref entities — in one transaction,
plus the provenance edges that name the shot or one of those acceptance
entities. A shot that carries acceptance references or a media binding is now
removable; no other shot's rows are touched, and a deleted acceptance id is
never reused (the migration-005 identity guarantee). A stale `shotId` is
`shot_not_found`, a second removal of the same shot is `shot_not_found`, and a
stale head is `stale-revision`.

## `escapeHatch` admission

An `escapeHatch` names a renderer document, so it is admitted by the same rule as
a `renderer` rebind: the ref must be an admitted document for the owning project
whose admission `rendererId` equals the escape hatch's `rendererId`. An
unadmitted ref is refused (`RendererDocumentError`, code `legacy-document`), a
ref admitted only for another project is `wrong-project`, a rendererId mismatch
is `wrong-kind-or-version`, and the read-only legacy renderer id `canvas` is
refused. Nothing is stored on a refusal. A shot that already stores an escape
hatch keeps working when another field is patched.

## Single-instance capability families

`camera.move` and `transition` are **single-instance** families: the composition
draws only the first of each. A `patch.capability` that carries two or more
invocations of one of those families is refused before any write with
`validation_failed`; the issues name every offending index (code
`CAPABILITY_FAMILY_DUPLICATE`, paths `/capability/<i>`). `content.*` and
`narration.speak` are multi-instance and unaffected. The `camera_move` /
`transition` tools also work on a shot that already carries `content.*` /
`narration.speak` invocations: those are carried through unchanged and only the
family invocation is replaced in place (FP50-FIX-01). Remember the whole-array
replacement rule below: a patch carrying only a `transition` **removes** an
earlier `camera.move` unless you include it.

A standard MCP client that sends no `_meta.currentShotId` cannot use the
`camera_move` / `transition` tools (they fail with `no-current-shot`). Set camera
moves and transitions through `update_shot` with `patch.capability` instead: place
the single `camera.move` / `transition` invocation in the shot's `capability`
array together with every other invocation the shot must keep. The whole array is
replaced on each call, so a patch that omits an existing invocation removes it.

## Example

```json
{ "name": "update_shot", "arguments": { "shotId": "proj:shot-1", "op": "remove" } }
```

## Content layers (FP48)

`patch.capability` is also how a content layer is placed: one typed
`{ capabilityId: "content.<name>", version: "1", params, time }` invocation per
layer (later invocations draw over earlier ones; the array is replaced whole on
each call). The six ids, their parameters, the 16-layer cap and the write-time
refusal rules are in [content-components.md](../content-components.md#addressing-a-component-from-a-shot-fp48).

```json
{
  "name": "update_shot",
  "arguments": {
    "shotId": "proj:shot-1",
    "patch": {
      "capability": [
        {
          "capabilityId": "content.code",
          "version": "1",
          "params": { "width": 640, "height": 360, "source": "print('hi')", "language": "python" },
          "time": { "atFrame": 0, "durationInFrames": 90 }
        }
      ]
    }
  }
}
```

## Narration (FP49)

A narration segment is one typed `narration.speak` invocation in the SAME
`patch.capability` array (the array is replaced whole, exactly like a content
layer). `params` is the closed set `{ text, voiceId, language, speed? }` and
`time` is the required, non-null narration window `{ atFrame, durationInFrames }`
inside the shot. The id/version are `narration.speak` / `"1"`; segments play in
`atFrame` order.

```json
{
  "name": "update_shot",
  "arguments": {
    "shotId": "proj:shot-1",
    "patch": {
      "capability": [
        {
          "capabilityId": "narration.speak",
          "version": "1",
          "params": { "text": "欢迎来到本课程。", "voiceId": "melo-zh-default", "language": "zh" },
          "time": { "atFrame": 0, "durationInFrames": 90 }
        }
      ]
    }
  }
}
```

Rules enforced at write time (nothing is persisted on refusal):

- `voiceId` must be a registered LOCAL voice (`melo-zh-default`); an unknown or
  gateway (external) voice is refused (`NARRATION_UNKNOWN_VOICE`).
- `language` must be one the voice supports (`zh`); `speed` stays in range.
- `text` is validated as safe narration/caption text, at most 2000 characters,
  and at most **48 characters** so the burn-in block stays inside the frame
  (`NARRATION_TEXT_TOO_LONG_FOR_BURN_IN`).
- The window must lie inside the shot, must not overlap another narration
  segment, and at most **16** segments are allowed per shot.
- The host must have a narration delivery port configured; otherwise every
  narration write is refused (`NARRATION_DELIVERY_NOT_CONFIGURED`) — there is no
  silent video-only fallback.

At `render` with `mode=export` (and only there) the narration is synthesized
locally, muxed as one audio stream and delivered with captions. If the measured
clip is longer than the declared window the export fails closed with
`NARRATION_EXCEEDS_WINDOW` (the measured seconds are returned so the window can
be widened; nothing is truncated or time-stretched). Captions are delivered as a
**SRT sidecar plus a burned-in caption band**, one cue per segment; the MP4
carries **no soft-subtitle stream** and no word-level timing is fabricated.
Repeated exports of one revision reuse the synthesized asset. Preview never
synthesizes or muxes, but preview frames show the same burn-in.

## Motion Scene (FP52 + Scene Studio)

`patch.capability` also carries a **Motion Scene**: one closed `motion.scene`
version `"1"` invocation whose `params` are a pure-data Scene document (layers
with parent transforms, keyframe tracks, ordered effects and an alpha matte).
There is no new model-visible tool and no new shot field. The full contract —
the document form, the reference form, stable-id 3-way landing merge with
Bidirectional Scene Studio edits, L1 coexistence with `content.*`/`vcg.*`, the
256 KiB cap, the typed refusals, and marker read-back — is in
[motion-scene.md](../motion-scene.md).

Write the **document form** in `params`; afterwards `list_shots` returns only
the four-key marker while the Scene bytes live in CAS:

```json
{
  "name": "update_shot",
  "arguments": {
    "shotId": "proj:shot-1",
    "patch": {
      "capability": [
        {
          "capabilityId": "motion.scene",
          "version": "1",
          "params": {
            "sceneVersion": "1",
            "fps": 30,
            "nextLayerSeq": 2,
            "compositions": {
              "main": {
                "width": 640,
                "height": 360,
                "durationFrames": 90,
                "layers": [
                  {
                    "layerId": "card",
                    "kind": "shape",
                    "inFrame": 0,
                    "outFrame": 90,
                    "transform": {
                      "position": {
                        "kind": "keyframes",
                        "keys": [
                          { "keyId": "k1", "frame": 0, "value": [40, 40], "interp": "linear" },
                          {
                            "keyId": "k2",
                            "frame": 89,
                            "value": [400, 200],
                            "interp": "spring",
                            "spring": { "stiffness": 120, "damping": 14, "mass": 1 }
                          }
                        ]
                      }
                    },
                    "effects": [],
                    "source": { "shape": "rect", "w": 160, "h": 100, "fill": "#e0a030" }
                  }
                ]
              }
            }
          }
        }
      ]
    }
  }
}
```

Because `patch.capability` replaces the **whole** array, a later patch that
touches another capability must either re-send the Scene document (keeping
`layerId`/`keyId` stable so 3-way merge preserves untouched Studio edits) or
re-send the **reference form** `{ "kind": "scene-ref", "sceneRef": "sha256:<64 hex>" }`
(accepted only when that ref is already bound to this shot). An invalid Scene is
refused before anything is written, with a typed pointer path.
