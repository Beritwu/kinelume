# `set_time`

> Loaded on demand. Part of the [Master Handbook](../README.md). Group:
> project-lifecycle. Source of truth: `apps/mcp-server/src/tools/schemas/set-time.ts`.

## Purpose

Move an **advisory** current-frame cursor for a shot. Frame domain only; no
wall-clock time is accepted (AI-06). The cursor is an ADVISORY, session-scoped
value, never a Core command and never Project truth.

> The cursor is advisory: it changes **no** render, validate or export output, it
> is lost on restart, and it is not part of any revision. `set_time` exists to
> record where a session is looking; a render is always the whole shot.

## Parameters

| Name     | Type    | Required | Range      | Notes                       |
| -------- | ------- | -------- | ---------- | --------------------------- |
| `shotId` | string  | yes      | length ≥ 1 | The shot the cursor is for. |
| `frame`  | integer | yes      | ≥ 0        | Frame-domain cursor.        |

```handbook-tool
{
  "name": "set_time",
  "group": "project-lifecycle",
  "purpose": "Set the current frame cursor for a shot; frame-domain only.",
  "params": [
    { "name": "shotId", "type": "string", "required": true, "minLength": 1 },
    { "name": "frame", "type": "integer", "required": true, "minimum": 0 }
  ]
}
```

## Limits and quotas

- The cursor is ADVISORY and session-scoped: it is not persisted as Project
  truth, does not advance the head, changes no render/validate/export output and
  is lost on restart.
- Removing a shot drops its cursor, so no stale cursor entry survives.

## Common errors and corrective action

| Code                | Corrective action                                            |
| ------------------- | ------------------------------------------------------------ |
| `invalid-arguments` | `frame` must be an integer ≥ 0; `shotId` a non-empty string. |

## Example

```json
{ "name": "set_time", "arguments": { "shotId": "proj:shot-1", "frame": 30 } }
```
