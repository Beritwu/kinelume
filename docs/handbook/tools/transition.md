# `transition`

> Loaded on demand. Part of the [Master Handbook](../README.md). Group:
> motion-primitive. Source of truth: `apps/mcp-server/src/tools/schemas/transition.ts`.

## Purpose

Create a transition into or out of a shot. The kind and easing are closed enum
values over a frame-domain duration. The shot is selected by the session.

## Current shot and standard MCP clients

`transition` acts on the session's current shot, which only the per-call
`_meta.currentShotId` selects. A standard MCP client (for example one built on the
MCP SDK `callTool`) sends no `_meta`, so the tool cannot resolve a target and fails
with `no-current-shot`. Such a client sets transitions through `update_shot` with
`patch.capability` instead: put one `transition` invocation into the shot's
`capability` array (see [update_shot.md](./update_shot.md); the array is replaced
whole, so include every other invocation too).

## Parameters

| Name             | Type    | Required | Range / domain                                                                 | Notes                                                            |
| ---------------- | ------- | -------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `kind`           | string  | yes      | `fade, slide, wipe, dissolve`                                                  | Closed enum; mirrors the built-in `transition` style vocabulary. |
| `durationFrames` | integer | yes      | ≥ 1                                                                            | Frame domain.                                                    |
| `easing`         | string  | no       | `linear, easeIn, easeOut, easeInOut, spring, backOut, elasticOut, cubicBezier` | Closed enum.                                                     |

```handbook-tool
{
  "name": "transition",
  "group": "motion-primitive",
  "purpose": "Create a transition into or out of a shot; kind and easing are closed enum values.",
  "params": [
    { "name": "kind", "type": "string", "required": true, "enum": ["fade", "slide", "wipe", "dissolve"] },
    { "name": "durationFrames", "type": "integer", "required": true, "minimum": 1 },
    { "name": "easing", "type": "string", "required": false, "enum": ["linear", "easeIn", "easeOut", "easeInOut", "spring", "backOut", "elasticOut", "cubicBezier"] }
  ]
}
```

## Limits and quotas

- The session supplies the shot id.
- `transition` is a **single-instance** family (the composition draws only the
  first `transition`). A second `transition` call **replaces** the shot's
  existing `transition` invocation in place —its position is preserved and every
  other invocation is left untouched. There is never more than one `transition`
  per shot.
- **Content and narration shots.** A shot that already carries `content.*` layers
  (FP48) and/or `narration.speak` segments (FP49) accepts `transition` normally:
  those invocations are carried through unchanged and only the `transition` is
  (re)resolved, so the shot keeps every content layer and narration segment exactly
  as it was. A rejected `transition` writes nothing (all-or-nothing). `update_shot`
  still replaces the **whole** `capability` array, so a later `update_shot` must
  include the `transition` again to keep it.

## Common errors and corrective action

| Code                      | Corrective action                                                       |
| ------------------------- | ----------------------------------------------------------------------- |
| `invalid-arguments`       | `kind` and `durationFrames` are required; `durationFrames` ≥ 1.         |
| `facade-target-not-found` | Select a shot in the session project.                                   |
| `no-current-shot`         | No `_meta.currentShotId` was sent. Use `update_shot` with `patch.capability`, or send `_meta`. |
| `capability-rejected`     | Read the field paths; nothing is written if any invocation is rejected. |
| `stale-revision`          | Re-read the head and retry.                                             |

Repeating a call with identical parameters is an idempotent no-op: it succeeds, returns the existing head in `headRevisionId` and appends no revision (FP50-FIX-02).

## Example

```json
{
  "name": "transition",
  "arguments": { "kind": "fade", "durationFrames": 12 },
  "_meta": { "currentShotId": "proj:shot-1" }
}
```
