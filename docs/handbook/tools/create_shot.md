# `create_shot`

> Loaded on demand. Part of the [Master Handbook](../README.md). Group:
> project-lifecycle. Source of truth: `apps/mcp-server/src/tools/schemas/create-shot.ts`.

## Purpose

Create a new shot in the current project. The id, `startFrame`, the default
`acceptance`, and the renderer binding are all decided by Core; the model only
supplies a frame-domain duration and an optional placement hint.

## Parameters

| Name             | Type    | Required | Range / domain | Notes                                                                       |
| ---------------- | ------- | -------- | -------------- | --------------------------------------------------------------------------- |
| `durationFrames` | integer | yes      | ≥ 1            | Frame domain only; no wall-clock seconds.                                   |
| `order`          | integer | no       | ≥ 0            | Placement hint; when omitted the shot is appended after the existing shots. |

```handbook-tool
{
  "name": "create_shot",
  "group": "project-lifecycle",
  "purpose": "Create a new shot in the current project; the renderer binding is decided by Core.",
  "params": [
    { "name": "durationFrames", "type": "integer", "required": true, "minimum": 1 },
    { "name": "order", "type": "integer", "required": false, "minimum": 0 }
  ]
}
```

## Limits and quotas

- Duration is a frame count; the project composition supplies fps/width/height.
- The renderer is never named here (S2). Core binds an admitted default document.

## Common errors and corrective action

| Code                                                         | Corrective action                                                     |
| ------------------------------------------------------------ | --------------------------------------------------------------------- |
| `invalid-arguments`                                          | `durationFrames` must be an integer ≥ 1; `order` an integer ≥ 0.      |
| `stale-revision`                                             | Re-read the head and retry; a write changes the head.                 |
| `renderer-unavailable`                                       | The production composition must expose the Remotion adapter.          |
| `EXPORT_DECLARED_DOCUMENT_UNREGISTERED` (later, at `render`) | The bound default document must be admitted; use the production root. |

## Example

```json
{ "name": "create_shot", "arguments": { "durationFrames": 120 } }
```

Returns `{ shot, headRevisionId }`; keep `shot.id` for later `targetRef` use and
`headRevisionId` for the next call's `_meta`.
