# `list_shots`

> Loaded on demand. Part of the [Master Handbook](../README.md). Group:
> project-lifecycle. Source of truth: `apps/mcp-server/src/tools/schemas/list-shots.ts`.

## Purpose

Read-only enumeration of the current project's shots with their ordering and
frame spans. Takes no parameters.

## Parameters

None.

```handbook-tool
{
  "name": "list_shots",
  "group": "project-lifecycle",
  "purpose": "List the shots of the current project with their ordering and frame spans.",
  "params": []
}
```

## Limits and quotas

- A read is guarded by the same canonical-head check as a write: a stale session
  fails closed rather than reading current state (ACR-FACTORY-FP01-001 §6.1/§6.2).

## Common errors and corrective action

| Code                | Corrective action                                       |
| ------------------- | ------------------------------------------------------- |
| `stale-revision`    | Re-read the head and retry; reads are not exempt.       |
| `invalid-arguments` | Pass no arguments (additional properties are rejected). |

## Example

```json
{ "name": "list_shots", "arguments": {} }
```

Returns `{ shots, headRevisionId }`.
