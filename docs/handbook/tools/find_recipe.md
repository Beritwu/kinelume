# `find_recipe`

> Loaded on demand. Part of the [Master Handbook](../README.md). Group:
> knowledge-recipe. Source of truth: `apps/mcp-server/src/tools/schemas/find-recipe.ts`.

## Purpose

Search the Shot Recipe index by a free-text query and return matching recipe
metadata (ids, names, categories, tags). Retrieval only: no recipe is ever
enumerated as a tool (S3).

## Parameters

| Name    | Type   | Required | Range      | Notes      |
| ------- | ------ | -------- | ---------- | ---------- |
| `query` | string | yes      | length ≥ 1 | Free text. |

```handbook-tool
{
  "name": "find_recipe",
  "group": "knowledge-recipe",
  "purpose": "Search the Shot Recipe index by free text and return matching recipe metadata; retrieval only.",
  "params": [
    { "name": "query", "type": "string", "required": true, "minLength": 1 }
  ]
}
```

## Limits and quotas

- The richer structured N03-05 filters are not exposed as tool parameters; the
  gateway maps the single `query`.
- `find_recipe` is still subject to the session admission check: a stale session
  fails closed.

## Common errors and corrective action

| Code                | Corrective action                   |
| ------------------- | ----------------------------------- |
| `invalid-arguments` | `query` must be a non-empty string. |
| `stale-revision`    | Re-read the head and retry.         |

## Example

```json
{ "name": "find_recipe", "arguments": { "query": "hero product reveal" } }
```
