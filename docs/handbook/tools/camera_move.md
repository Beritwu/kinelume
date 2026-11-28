# `camera_move`

> Loaded on demand. Part of the [Master Handbook](../README.md). Group:
> motion-primitive. Source of truth: `apps/mcp-server/src/tools/schemas/camera-move.ts`.

## Purpose

Apply a camera-movement family to the current shot. The movement direction is a
closed enum value, not a separate tool (the "one family, not one tool per action"
rule). The current shot is selected by the session (`_meta.currentShotId`), not by
a parameter.

## Current shot and standard MCP clients

`camera_move` acts on the session's current shot, which only the per-call
`_meta.currentShotId` selects. A standard MCP client (for example one built on the
MCP SDK `callTool`) sends no `_meta`, so the tool cannot resolve a target and fails
with `no-current-shot`. Such a client sets camera moves through `update_shot` with
`patch.capability` instead: put one `camera.move` invocation into the shot's
`capability` array (see [update_shot.md](./update_shot.md); the array is replaced
whole, so include every other invocation too).

## Parameters

| Name             | Type    | Required | Range / domain                                                                 | Notes                                                                        |
| ---------------- | ------- | -------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `direction`      | string  | yes      | `push, pull, orbit, dolly, follow`                                             | Closed enum; equals the registry `camera.move` enum (`track` removed by FP08). |
| `durationFrames` | integer | yes      | ≥ 1                                                                            | Frame domain.                                                                |
| `amount`         | number  | no       | 0–1                                                                            | Optional ratio (registry `camera.move.amount`); registry default 0.5.        |
| `easing`         | string  | no       | `linear, easeIn, easeOut, easeInOut, spring, backOut, elasticOut, cubicBezier` | Closed enum; mirrors the protocol easing schema.                             |

```handbook-tool
{
  "name": "camera_move",
  "group": "motion-primitive",
  "purpose": "Apply a camera movement family to the current shot; the direction is a closed enum value.",
  "params": [
    { "name": "direction", "type": "string", "required": true, "enum": ["push", "pull", "orbit", "dolly", "follow"] },
    { "name": "durationFrames", "type": "integer", "required": true, "minimum": 1 },
    { "name": "amount", "type": "number", "required": false, "minimum": 0, "maximum": 1 },
    { "name": "easing", "type": "string", "required": false, "enum": ["linear", "easeIn", "easeOut", "easeInOut", "spring", "backOut", "elasticOut", "cubicBezier"] }
  ]
}
```

## Limits and quotas

- The session supplies the shot id; a call with no selected shot cannot resolve
  its target.
- `amount` is a registered ratio in `[0, 1]`; a value outside the range, or an
  unsupported `direction`, is rejected (the enum no longer carries `track`).
- `camera_move` is a **single-instance** family (the composition draws only the
  first `camera.move`). A second `camera_move` call **replaces** the shot's
  existing `camera.move` invocation in place —its position in the capability
  array is preserved and every other invocation is left untouched. There is never
  more than one `camera.move` per shot.
- **Content and narration shots.** A shot that already carries `content.*` layers
  (FP48) and/or `narration.speak` segments (FP49) accepts `camera_move` normally:
  those invocations are carried through unchanged and only the `camera.move` is
  (re)resolved, so the shot keeps every content layer and narration segment exactly
  as it was. A rejected `camera_move` writes nothing (all-or-nothing). `update_shot`
  still replaces the **whole** `capability` array, so a later `update_shot` must
  include the `camera_move` again to keep it.
- FP08 freezes the family's measurable semantics: `direction` **equals** the
  registry-resolvable `camera.move` set (no member exists on one side only),
  `push`/`pull` change the subject's scale, and `orbit` translates it
  horizontally. The measurable anchors are host-owned verifier data, not model
  input.

## Common errors and corrective action

| Code                            | Corrective action                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| `invalid-arguments`             | `direction` must be one of the closed enum (`track` is not a member); `amount` in `[0,1]`. |
| `no-current-shot`               | No `_meta.currentShotId` was sent. Use `update_shot` with `patch.capability`, or send `_meta`. |
| `facade-target-not-found`       | Select a shot that belongs to the session project.                                         |
| `capability-rejected`           | Read the field paths; the whole batch is validated all-or-nothing.                         |
| `capability-family-unavailable` | Report as a projection defect; the runtime family must exist.                              |
| `stale-revision`                | Re-read the head and retry.                                                                |

Repeating a call with identical parameters is an idempotent no-op: it succeeds, returns the existing head in `headRevisionId` and appends no revision (FP50-FIX-02).

## Example

```json
{
  "name": "camera_move",
  "arguments": { "direction": "push", "durationFrames": 60 },
  "_meta": { "currentShotId": "proj:shot-1" }
}
```
